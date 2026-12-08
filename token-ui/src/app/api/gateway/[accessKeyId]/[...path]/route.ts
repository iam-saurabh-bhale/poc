import { NextRequest, NextResponse } from "next/server";
import { SpanStatusCode } from "@opentelemetry/api";
import { prisma } from "@/lib/prisma";
import { decryptSecret, secretMatchesHash } from "@/lib/crypto";
import { PROVIDERS, extractModel, type ProviderName } from "@/lib/providers";
import { gatewayTracer, recordAuthFailure, recordGatewayCallMetrics, recordGuardrailFlags } from "@/lib/telemetry";
import { scanText } from "@/lib/guardrails";

// Every call an engineer's agent makes goes through here. This is the
// only place credential-swapping and observability capture happen —
// by design, there is no second path that would let data go missing.

// Every request must hit the real provider live — never a cached copy.
export const dynamic = "force-dynamic";

const HOP_BY_HOP_HEADERS = new Set([
  "host",
  "connection",
  "content-length",
  "authorization",
  "x-goog-api-key",
]);

function extractProvidedSecret(req: NextRequest): string | undefined {
  const auth = req.headers.get("authorization");
  if (auth?.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();

  const goog = req.headers.get("x-goog-api-key");
  if (goog) return goog;

  const keyParam = req.nextUrl.searchParams.get("key");
  if (keyParam) return keyParam;

  return undefined;
}

async function handle(
  req: NextRequest,
  { params }: { params: Promise<{ accessKeyId: string; path: string[] }> }
) {
  const { accessKeyId, path: pathSegments } = await params;
  const path = pathSegments.join("/");

  return gatewayTracer.startActiveSpan("gateway.call", async (span) => {
    span.setAttributes({ "gateway.access_key_id": accessKeyId, "gateway.endpoint": path, "http.method": req.method });
    const start = Date.now();

    try {
      const accessKey = await prisma.accessKey.findUnique({
        where: { id: accessKeyId },
        include: { credential: true },
      });

      if (!accessKey) {
        span.setStatus({ code: SpanStatusCode.ERROR, message: "unknown access key" });
        return NextResponse.json({ error: "Unknown access key" }, { status: 404 });
      }
      span.setAttributes({ "gateway.owner": accessKey.owner, "gateway.provider": accessKey.credential.provider });

      if (accessKey.status !== "active") {
        recordAuthFailure({ owner: accessKey.owner, provider: accessKey.credential.provider, reason: "revoked" });
        span.setStatus({ code: SpanStatusCode.ERROR, message: "access key revoked" });
        return NextResponse.json({ error: "This access key has been revoked" }, { status: 403 });
      }

      const providedSecret = extractProvidedSecret(req);
      if (!providedSecret || !secretMatchesHash(providedSecret, accessKey.secretHash)) {
        recordAuthFailure({ owner: accessKey.owner, provider: accessKey.credential.provider, reason: "bad_secret" });
        span.setStatus({ code: SpanStatusCode.ERROR, message: "invalid secret" });
        return NextResponse.json({ error: "Invalid or missing secret" }, { status: 401 });
      }

      const provider = accessKey.credential.provider as ProviderName;
      const adapter = PROVIDERS[provider];
      const realToken = decryptSecret(accessKey.credential);

      const search = req.nextUrl.search; // includes the leading "?" if present
      const targetUrl = `${adapter.baseUrl}/${path}${search}`;

      const outgoingHeaders = new Headers();
      req.headers.forEach((value, key) => {
        if (!HOP_BY_HOP_HEADERS.has(key.toLowerCase())) outgoingHeaders.set(key, value);
      });
      adapter.applyAuth(outgoingHeaders, realToken);

      const hasBody = req.method !== "GET" && req.method !== "HEAD";
      const requestBodyText = hasBody ? await req.text() : undefined;
      let requestBodyJson: unknown;
      if (requestBodyText) {
        try {
          requestBodyJson = JSON.parse(requestBodyText);
        } catch {
          // non-JSON body (e.g. file upload); fine, just skip model extraction from it
        }
      }
      const model = extractModel(provider, path, requestBodyJson);
      if (model) span.setAttribute("gateway.model", model);

      const requestFlags = scanText(adapter.extractText(requestBodyJson)).map((f) => `request:${f}`);

      let upstream: Response;
      try {
        upstream = await fetch(targetUrl, {
          method: req.method,
          headers: outgoingHeaders,
          body: requestBodyText,
          cache: "no-store",
        });
      } catch {
        const latencyMs = Date.now() - start;
        await recordOutcome({
          accessKeyId: accessKey.id,
          owner: accessKey.owner,
          provider,
          method: req.method,
          endpoint: path,
          model,
          status: "error",
          statusCode: 502,
          latencyMs,
          errorCode: "upstream_unreachable",
          flags: requestFlags,
        });
        span.setStatus({ code: SpanStatusCode.ERROR, message: "upstream unreachable" });
        return NextResponse.json({ error: "Upstream provider unreachable" }, { status: 502 });
      }

      const latencyMs = Date.now() - start;
      const responseText = await upstream.text();
      let responseJson: unknown;
      try {
        responseJson = JSON.parse(responseText);
      } catch {
        // streaming or non-JSON response; usage/cost capture is best-effort only
      }

      const { inputTokens, outputTokens } = adapter.extractUsage(responseJson);
      const costUsd = adapter.estimateCostUsd(model, inputTokens, outputTokens);
      // Gemini's error body carries a numeric `error.code` (e.g. 404); OpenAI's
      // is already a string. errorCode is String? in the schema, so coerce
      // either shape instead of handing Prisma a number.
      const rawErrorCode = upstream.ok
        ? undefined
        : (responseJson as any)?.error?.code ?? (responseJson as any)?.error?.status;
      const errorCode = rawErrorCode == null ? undefined : String(rawErrorCode);

      const responseFlags = scanText(adapter.extractText(responseJson)).map((f) => `response:${f}`);
      const flags = [...requestFlags, ...responseFlags];

      await recordOutcome({
        accessKeyId: accessKey.id,
        owner: accessKey.owner,
        provider,
        method: req.method,
        endpoint: path,
        model,
        status: upstream.ok ? "ok" : "error",
        statusCode: upstream.status,
        latencyMs,
        inputTokens,
        outputTokens,
        costUsd,
        errorCode,
        flags,
      });

      span.setAttributes({
        "http.status_code": upstream.status,
        ...(inputTokens != null ? { "gateway.input_tokens": inputTokens } : {}),
        ...(outputTokens != null ? { "gateway.output_tokens": outputTokens } : {}),
        ...(costUsd != null ? { "gateway.cost_usd": costUsd } : {}),
        ...(flags.length > 0 ? { "gateway.guardrail_flags": flags.join(",") } : {}),
      });
      span.setStatus(upstream.ok ? { code: SpanStatusCode.OK } : { code: SpanStatusCode.ERROR, message: errorCode });

      const responseHeaders = new Headers();
      upstream.headers.forEach((value, key) => {
        if (key.toLowerCase() !== "content-encoding" && key.toLowerCase() !== "content-length") {
          responseHeaders.set(key, value);
        }
      });

      return new NextResponse(responseText, { status: upstream.status, headers: responseHeaders });
    } finally {
      span.end();
    }
  });
}

async function recordOutcome(args: {
  accessKeyId: string;
  owner: string;
  provider: string;
  method: string;
  endpoint: string;
  model?: string;
  status: "ok" | "error";
  statusCode: number;
  latencyMs: number;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  errorCode?: string;
  flags?: string[];
}) {
  const { accessKeyId, owner, provider, ...callData } = args;

  await prisma.call.create({ data: { accessKeyId, ...callData, flags: callData.flags ?? [] } });

  if (args.flags?.length) recordGuardrailFlags({ owner, provider, flags: args.flags });

  const metrics: { name: string; value: number }[] = [{ name: "latency_ms", value: args.latencyMs }];
  const totalTokens = (args.inputTokens ?? 0) + (args.outputTokens ?? 0);
  if (totalTokens > 0) metrics.push({ name: "tokens", value: totalTokens });
  if (args.costUsd != null) metrics.push({ name: "cost_usd", value: args.costUsd });
  if (args.status === "error") metrics.push({ name: "error", value: 1 });

  await prisma.metric.createMany({
    data: metrics.map((m) => ({ accessKeyId, name: m.name, value: m.value })),
  });

  recordGatewayCallMetrics({
    owner,
    provider,
    model: args.model,
    status: args.status,
    latencyMs: args.latencyMs,
    inputTokens: args.inputTokens,
    outputTokens: args.outputTokens,
    costUsd: args.costUsd,
    errorCode: args.errorCode,
  });
}

export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE };
