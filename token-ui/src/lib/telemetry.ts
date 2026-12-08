import { metrics, trace } from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";
import { NodeTracerProvider, BatchSpanProcessor } from "@opentelemetry/sdk-trace-node";
import { MeterProvider, PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { ALL_SIGNALS } from "./guardrails";

// Every gateway call is both a trace (for Langfuse-style call/prompt
// inspection) and a set of metrics (for Grafana-style dashboards and
// alerting). Both are emitted as OTLP to a local Collector, which fans
// them out — see otel-collector-config.yaml. This module is the only
// place that touches the OTel SDK directly.

const OTLP_ENDPOINT = process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? "http://localhost:4318";

const resource = resourceFromAttributes({
  [ATTR_SERVICE_NAME]: "agent-observability-gateway",
});

let initialized = false;

function ensureInitialized() {
  if (initialized) return;
  initialized = true;

  const tracerProvider = new NodeTracerProvider({
    resource,
    spanProcessors: [new BatchSpanProcessor(new OTLPTraceExporter({ url: `${OTLP_ENDPOINT}/v1/traces` }))],
  });
  tracerProvider.register();

  const meterProvider = new MeterProvider({
    resource,
    readers: [
      new PeriodicExportingMetricReader({
        exporter: new OTLPMetricExporter({ url: `${OTLP_ENDPOINT}/v1/metrics` }),
        exportIntervalMillis: 10_000,
      }),
    ],
  });
  metrics.setGlobalMeterProvider(meterProvider);
}

ensureInitialized();

export const gatewayTracer = trace.getTracer("agent-observability-gateway");
const meter = metrics.getMeter("agent-observability-gateway");

const callsTotal = meter.createCounter("gateway_calls_total", {
  description: "Proxied calls handled by the gateway",
});
const latencyHistogram = meter.createHistogram("gateway_call_latency", {
  description: "Latency of proxied calls, in milliseconds",
  unit: "ms",
});
const tokensTotal = meter.createCounter("gateway_call_tokens_total", {
  description: "Tokens consumed through the gateway",
});
const costTotal = meter.createCounter("gateway_call_cost_usd_total", {
  description: "Estimated $ cost of calls through the gateway",
});
// Tracks calls that consumed tokens but have no cost estimate at all,
// because the model has no entry in providers.ts' pricing tables (e.g.
// a newly released or renamed model). Without this, such calls just
// vanish from cost_usd sums instead of reading as "unknown" — silently
// undercounting spend rather than flagging the gap.
const unpricedCallsTotal = meter.createCounter("gateway_call_cost_unknown_total", {
  description: "Calls that consumed tokens but have no cost estimate (model missing from the pricing table)",
});
const errorsTotal = meter.createCounter("gateway_call_errors_total", {
  description: "Proxied calls that ended in an error",
});
const authFailuresTotal = meter.createCounter("gateway_auth_failures_total", {
  description: "Requests rejected for a bad or revoked access key secret",
});
// Pre-registered at 0 for the same reason as the guardrail signals below: without a baseline,
// a single rare auth failure is invisible to a rate()/increase() panel or alert, since the
// counter's first-ever sample already carries its incremented value. No owner/provider label
// here either, for the same reason — can't pre-register a baseline per access key issued over
// time, and this metric is only ever queried aggregated by reason anyway.
for (const reason of ["bad_secret", "revoked"] as const) {
  authFailuresTotal.add(0, { reason });
}
const guardrailFlagsTotal = meter.createCounter("gateway_guardrail_flags_total", {
  description: "Request/response content matched by the gateway's regex-based guardrail scan (PII, secret leakage, prompt injection)",
});
// Pre-register every known (direction, category, signal) combination at 0, so a single rare flag
// is actually detectable by a rate()/increase() query — see ALL_SIGNALS' doc comment in
// guardrails.ts. No owner/provider label here deliberately: with those included, every
// owner/provider pair would need its own pre-registered baseline, which isn't knowable up front
// (new access keys get issued over time) — per-call, per-owner detail already lives in Postgres'
// Call.flags; this metric is only ever queried aggregated by category/direction anyway.
for (const direction of ["request", "response"] as const) {
  for (const signal of ALL_SIGNALS) {
    guardrailFlagsTotal.add(0, { direction, category: signal.category, signal: signal.id });
  }
}

export function recordGatewayCallMetrics(args: {
  owner: string;
  provider: string;
  model?: string;
  status: "ok" | "error";
  latencyMs: number;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  errorCode?: string;
}) {
  const attributes = { owner: args.owner, provider: args.provider, status: args.status };

  callsTotal.add(1, attributes);
  latencyHistogram.record(args.latencyMs, attributes);

  const tokens = (args.inputTokens ?? 0) + (args.outputTokens ?? 0);
  if (tokens > 0) tokensTotal.add(tokens, attributes);
  if (args.costUsd != null) {
    costTotal.add(args.costUsd, attributes);
  } else if (tokens > 0) {
    unpricedCallsTotal.add(1, { owner: args.owner, provider: args.provider, model: args.model ?? "unknown" });
  }
  if (args.status === "error") {
    errorsTotal.add(1, { ...attributes, error_code: args.errorCode ?? "unknown" });
  }
}

export function recordAuthFailure(args: { reason: "bad_secret" | "revoked" }) {
  authFailuresTotal.add(1, { reason: args.reason });
}

/** `flags` are "direction:category:id" strings, e.g. "request:pii:email" — see guardrails.ts. */
export function recordGuardrailFlags(args: { flags: string[] }) {
  for (const flag of args.flags) {
    const [direction, category, signal] = flag.split(":");
    guardrailFlagsTotal.add(1, { direction, category, signal });
  }
}
