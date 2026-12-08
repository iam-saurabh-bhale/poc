export type ProviderName = "openai" | "gemini";

type Pricing = { inPerToken: number; outPerToken: number };

const OPENAI_PRICING: Record<string, Pricing> = {
  "gpt-4o": { inPerToken: 2.5 / 1_000_000, outPerToken: 10 / 1_000_000 },
  "gpt-4o-mini": { inPerToken: 0.15 / 1_000_000, outPerToken: 0.6 / 1_000_000 },
  "gpt-3.5-turbo": { inPerToken: 0.5 / 1_000_000, outPerToken: 1.5 / 1_000_000 },
};

const GEMINI_PRICING: Record<string, Pricing> = {
  "gemini-1.5-pro": { inPerToken: 1.25 / 1_000_000, outPerToken: 5 / 1_000_000 },
  "gemini-1.5-flash": { inPerToken: 0.075 / 1_000_000, outPerToken: 0.3 / 1_000_000 },
};

// Approximate max input context, in tokens — used only to flag a prompt
// approaching the limit (the "Context window" alert), not to enforce it.
const OPENAI_CONTEXT_WINDOW: Record<string, number> = {
  "gpt-4o": 128_000,
  "gpt-4o-mini": 128_000,
  "gpt-3.5-turbo": 16_385,
};
const GEMINI_CONTEXT_WINDOW: Record<string, number> = {
  "gemini-1.5-pro": 2_097_152,
  "gemini-1.5-flash": 1_048_576,
};

export interface ProviderAdapter {
  name: ProviderName;
  baseUrl: string;
  /** Mutates outgoing headers to carry the real token, in this provider's own shape. */
  applyAuth(headers: Headers, realToken: string): void;
  /** Pulls token usage out of a parsed JSON response body, if present. */
  extractUsage(body: unknown): { inputTokens?: number; outputTokens?: number };
  /** Best-effort $ cost for a call, given a model name and token counts. */
  estimateCostUsd(model: string | undefined, inputTokens?: number, outputTokens?: number): number | undefined;
  /** Best-effort plain text of a request or response body, for the guardrail scan. Empty string if unrecognized. */
  extractText(body: unknown): string;
}

function partsText(parts: unknown, textKey: string): string {
  if (!Array.isArray(parts)) return "";
  return parts.map((p: any) => (typeof p?.[textKey] === "string" ? p[textKey] : "")).join(" ");
}

const openai: ProviderAdapter = {
  name: "openai",
  baseUrl: "https://api.openai.com",
  applyAuth(headers, realToken) {
    headers.set("authorization", `Bearer ${realToken}`);
  },
  extractUsage(body) {
    const usage = (body as any)?.usage;
    return {
      inputTokens: usage?.prompt_tokens,
      outputTokens: usage?.completion_tokens,
    };
  },
  estimateCostUsd(model, inputTokens, outputTokens) {
    if (!model) return undefined;
    const pricing = OPENAI_PRICING[model];
    if (!pricing) return undefined;
    return (inputTokens ?? 0) * pricing.inPerToken + (outputTokens ?? 0) * pricing.outPerToken;
  },
  extractText(body) {
    const b = body as any;
    // Chat Completions request shape: { messages: [{ role, content }] }.
    // `content` is either a plain string or an array of parts (multimodal).
    if (Array.isArray(b?.messages)) {
      return b.messages.map((m: any) => (typeof m?.content === "string" ? m.content : partsText(m?.content, "text"))).join("\n");
    }
    // Chat Completions response shape: { choices: [{ message: { content } }] }.
    if (Array.isArray(b?.choices)) {
      return b.choices
        .map((c: any) => (typeof c?.message?.content === "string" ? c.message.content : partsText(c?.message?.content, "text")))
        .join("\n");
    }
    return "";
  },
};

const gemini: ProviderAdapter = {
  name: "gemini",
  baseUrl: "https://generativelanguage.googleapis.com",
  applyAuth(headers, realToken) {
    headers.set("x-goog-api-key", realToken);
  },
  extractUsage(body) {
    const usage = (body as any)?.usageMetadata;
    return {
      inputTokens: usage?.promptTokenCount,
      outputTokens: usage?.candidatesTokenCount,
    };
  },
  estimateCostUsd(model, inputTokens, outputTokens) {
    if (!model) return undefined;
    const pricing = GEMINI_PRICING[model];
    if (!pricing) return undefined;
    return (inputTokens ?? 0) * pricing.inPerToken + (outputTokens ?? 0) * pricing.outPerToken;
  },
  extractText(body) {
    const b = body as any;
    // Request shape: { contents: [{ role, parts: [{ text }] }] }.
    if (Array.isArray(b?.contents)) {
      return b.contents.map((c: any) => partsText(c?.parts, "text")).join("\n");
    }
    // Response shape: { candidates: [{ content: { parts: [{ text }] } }] }.
    if (Array.isArray(b?.candidates)) {
      return b.candidates.map((c: any) => partsText(c?.content?.parts, "text")).join("\n");
    }
    return "";
  },
};

export const PROVIDERS: Record<ProviderName, ProviderAdapter> = { openai, gemini };

/**
 * The base URL to hand an engineer for a given access key, shaped so a
 * stock provider SDK can be pointed at it with just a baseURL + apiKey
 * change — no other code change. OpenAI's SDK expects its own "/v1"
 * baked into the base URL; Gemini's REST paths already start with
 * their own version segment, so the gateway root is enough.
 */
export function buildIssuedPath(accessKeyId: string, provider: ProviderName): string {
  const suffix = provider === "openai" ? "/v1" : "";
  return `/api/gateway/${accessKeyId}${suffix}`;
}

/** Best-effort model name, read from the request path (Gemini) or body (OpenAI). */
export function extractModel(provider: ProviderName, path: string, requestBody: unknown): string | undefined {
  if (provider === "gemini") {
    const match = path.match(/models\/([^/:]+):/);
    return match?.[1];
  }
  return (requestBody as any)?.model;
}

/** Approximate max input context for a model, if known. */
export function getContextWindow(provider: ProviderName, model: string): number | undefined {
  return provider === "gemini" ? GEMINI_CONTEXT_WINDOW[model] : OPENAI_CONTEXT_WINDOW[model];
}
