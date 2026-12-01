import "dotenv/config";
import express from "express";
import OpenAI from "openai";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The web-UI twin of index.js: same idea — a stock OpenAI SDK client
// pointed at the gateway's issued URL + secret — just with a browser
// chat box instead of a terminal prompt, and a settings panel so the
// URL/secret can be updated from the page instead of editing .env and
// restarting the container.
//
// The secret is never sent back to the browser once saved — only its
// last 4 characters — matching the same reveal-once policy the vault
// itself uses.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT ?? 3300;
const DATA_DIR = path.join(__dirname, "data");
const CONFIG_FILE = path.join(DATA_DIR, "config.json");

let config = loadConfig();
let client = buildClient(config);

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

function buildClient(cfg) {
  return isConfigured(cfg) ? new OpenAI({ baseURL: cfg.baseURL, apiKey: cfg.apiKey }) : null;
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
  client = buildClient(config);
  saveConfig(config);

  console.log(`Settings updated — now talking through the gateway at ${config.baseURL}`);

  res.json({
    configured: isConfigured(config),
    baseURL: config.baseURL || null,
    model: config.model,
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
    const completion = await client.chat.completions.create({
      model: config.model,
      messages,
      // The gateway buffers full responses today — streaming isn't
      // passed through yet, so this stays off.
      stream: false,
    });
    const reply = completion.choices[0]?.message?.content ?? "(empty response)";
    res.json({ reply });
  } catch (err) {
    res.status(502).json({ error: err?.message ?? String(err) });
  }
});

app.listen(PORT, () => {
  console.log(`Agent chat UI: http://localhost:${PORT}`);
  console.log(isConfigured(config) ? `Talking through the gateway at ${config.baseURL}` : "Not configured yet — open Settings in the page");
});
