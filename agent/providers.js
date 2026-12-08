import OpenAI from "openai";

// Both example clients (CLI + web UI) share this: pick the wire format
// based on how token-ui shaped the issued Base URL. Only OpenAI
// credentials get a trailing "/v1" (see buildIssuedPath in
// token-ui/src/lib/providers.ts) — Gemini's own paths already carry a
// version segment, so its issued URL doesn't need one.
export function detectProvider(baseURL) {
  return baseURL.replace(/\/+$/, "").endsWith("/v1") ? "openai" : "gemini";
}

export async function chat({ baseURL, apiKey, model, messages }) {
  return detectProvider(baseURL) === "openai"
    ? chatOpenAI({ baseURL, apiKey, model, messages })
    : chatGemini({ baseURL, apiKey, model, messages });
}

async function chatOpenAI({ baseURL, apiKey, model, messages }) {
  const client = new OpenAI({ baseURL, apiKey });
  const completion = await client.chat.completions.create({ model, messages, stream: false });
  return completion.choices[0]?.message?.content ?? "(empty response)";
}

// Gemini speaks a different wire format entirely: "contents" of
// {role: "user"|"model", parts: [{text}]} instead of OpenAI's
// {role, content} messages, a top-level systemInstruction instead of a
// "system" message, and the model name goes in the path, not the body.
async function chatGemini({ baseURL, apiKey, model, messages }) {
  const systemParts = messages.filter((m) => m.role === "system").map((m) => m.content);
  const contents = messages
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] }));

  const body = {
    contents,
    ...(systemParts.length ? { systemInstruction: { parts: [{ text: systemParts.join("\n") }] } } : {}),
  };

  const url = `${baseURL.replace(/\/+$/, "")}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify(body),
  });

  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }

  if (!res.ok) {
    throw new Error(data?.error?.message ?? text ?? `HTTP ${res.status}`);
  }

  const parts = data?.candidates?.[0]?.content?.parts ?? [];
  const reply = parts.map((p) => p.text ?? "").join("");
  return reply || "(empty response)";
}
