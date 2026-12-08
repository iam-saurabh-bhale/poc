import "dotenv/config";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chat, detectProvider } from "./providers.js";

// The web-UI twin of index.js: same idea — a client pointed at the
// gateway's issued URL + secret — just with a browser chat box instead
// of a terminal prompt, and a settings panel so the URL/secret can be
// updated from the page instead of editing .env and restarting the
// container. See providers.js for how the wire format (OpenAI vs.
// Gemini) is picked.
//
// The secret is never sent back to the browser once saved — only its
// last 4 characters — matching the same reveal-once policy the vault
// itself uses.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT ?? 3300;
const DATA_DIR = path.join(__dirname, "data");
const CONFIG_FILE = path.join(DATA_DIR, "config.json");

let config = loadConfig();

function loadConfig() {
  try {
    const saved = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
    // A config saved from the settings panel takes over from .env entirely,
    // so a later env change doesn't silently resurrect an old secret.
    return {
      baseURL: saved.baseURL ?? "",
      apiKey: saved.apiKey ?? "",
      model: saved.model ?? "gpt-4o-mini",
    };
  } catch {
    const baseURL = process.env.GATEWAY_BASE_URL ?? "";
    return {
      baseURL: baseURL.includes("REPLACE_WITH") ? "" : baseURL,
      apiKey: process.env.GATEWAY_SECRET ?? "",
      model: process.env.GATEWAY_MODEL ?? "gpt-4o-mini",
    };
  }
}

function saveConfig(next) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2));
}

function isConfigured(cfg) {
  return Boolean(cfg.baseURL && cfg.apiKey);
}

function last4(value) {
  return value ? value.slice(-4) : null;
}

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

app.get("/api/status", (_req, res) => {
  res.json({
    configured: isConfigured(config),
    baseURL: config.baseURL || null,
    model: config.model,
    provider: config.baseURL ? detectProvider(config.baseURL) : null,
    secretLast4: last4(config.apiKey),
  });
});

app.post("/api/config", (req, res) => {
  const { baseURL, secret, model } = req.body ?? {};

  if (typeof baseURL !== "string" || !baseURL.trim()) {
    return res.status(400).json({ error: "baseURL is required" });
  }

  const next = {
    baseURL: baseURL.trim(),
    // Blank secret = keep the one already saved, so re-saving the URL
    // or model doesn't force re-pasting the secret every time.
    apiKey: typeof secret === "string" && secret.trim() ? secret.trim() : config.apiKey,
    model: typeof model === "string" && model.trim() ? model.trim() : config.model,
  };

  config = next;
  saveConfig(config);

  console.log(`Settings updated — now talking through the gateway at ${config.baseURL} (provider: ${detectProvider(config.baseURL)})`);

  res.json({
    configured: isConfigured(config),
    baseURL: config.baseURL || null,
    model: config.model,
    provider: detectProvider(config.baseURL),
    secretLast4: last4(config.apiKey),
  });
});

app.post("/api/chat", async (req, res) => {
  if (!isConfigured(config)) {
    return res.status(503).json({
      error: "Not configured — set the gateway URL and secret in Settings first.",
    });
  }

  const messages = Array.isArray(req.body?.messages) ? req.body.messages : [];
  if (messages.length === 0) {
    return res.status(400).json({ error: "messages must be a non-empty array" });
  }

  try {
    const reply = await chat({ baseURL: config.baseURL, apiKey: config.apiKey, model: config.model, messages });
    res.json({ reply });
  } catch (err) {
    res.status(502).json({ error: err?.message ?? String(err) });
  }
});

app.listen(PORT, () => {
  console.log(`Agent chat UI: http://localhost:${PORT}`);
  console.log(
    isConfigured(config)
      ? `Talking through the gateway at ${config.baseURL} (provider: ${detectProvider(config.baseURL)})`
      : "Not configured yet — open Settings in the page"
  );
});
