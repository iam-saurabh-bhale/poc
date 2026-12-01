# Agent Observability Dashboard

Phases 1 and 2 of the plan in [ARCHITECTURE.md](ARCHITECTURE.md): a credential vault + gateway
that issues engineers a URL and secret instead of a real AI provider token, captures every
proxied call's latency, tokens, cost, and errors automatically, and lets a non-technical owner
configure alerts on any of that from a form.

Four folders, one per concern:

- **[token-ui/](token-ui/)** — the admin UI (Next.js + Postgres): save provider Credentials,
  issue/revoke Access Keys, and the gateway/proxy + dashboard itself.
- **[agent/](agent/)** — an example client: a chatbot that talks through the gateway instead of
  a real provider, proving the "just a different URL + key" pitch.
- **[observability/](observability/)** — the OpenTelemetry Collector, Prometheus, and Grafana
  config that call-level telemetry fans out to.
- **[k8s/](k8s/)** — Kubernetes manifests for the same three components, one namespace each.

Call-level observability is emitted as OpenTelemetry (from token-ui) and fans out to:

- **Langfuse Cloud** — traces, for prompt/response-level call inspection
- **Prometheus + Grafana** — metrics, for dashboards and alerting

## Run it

```bash
cp token-ui/.env.example token-ui/.env
# fill in ENCRYPTION_KEY (openssl rand -base64 32) in BOTH .env files below
cp .env.example .env
docker compose up -d --build
```

- App: http://localhost:3000
- Example agent chat UI: http://localhost:3300 (needs `agent/.env` filled in — see [agent/](agent/))
- Grafana: http://localhost:3001 (anonymous access enabled for local use)
- Prometheus: http://localhost:9090

Then: add a Credential at `/credentials`, issue an Access Key at `/access-keys`, and point an
agent's OpenAI/Gemini client at the issued URL + secret instead of the real provider — see
[agent/](agent/) for a working example chatbot (web UI at http://localhost:3300, or a terminal
version) that does exactly this. Configure alerts at `/alerts` — token consumption, daily quota,
cost, input/output spikes, 429s, context-window headroom, per-model anomalies, monthly budget
forecast, and agent loops are all covered; a background check runs every 30s (or click "Check
now"), and each rule opens one alert that updates in place while it's still breaching and
auto-resolves once it clears — never a flood of duplicates. An optional webhook URL per rule
(e.g. a Slack incoming webhook) gets a POST on open/resolve, alongside the server log.

Without `LANGFUSE_PUBLIC_KEY`/`LANGFUSE_SECRET_KEY` set, trace export to Langfuse will fail
(401s in the `otel-collector` logs) but everything else — the gateway, the Postgres-backed
dashboard, and the Grafana metrics — works regardless.

## Run it on Kubernetes

See [k8s/](k8s/) — the same three components as separate namespaces (`token-ui`, `observability`,
`agent`), plus a `./scripts/configure-env.sh` that interactively sets up the Secrets/ConfigMaps
(encryption key, Postgres password, Langfuse keys, Slack webhook, Grafana admin password) and is
safe to re-run any time you need to rotate one.

## Local dev (outside Docker)

```bash
cd token-ui
nvm use --lts   # needs Node 18+; repo was built against v26
npm install
cd .. && docker compose up -d db   # or point DATABASE_URL at any Postgres
cd token-ui
npx prisma migrate dev
npm run dev
```

## Layout

- `token-ui/src/app` — pages (dashboard, credentials, access keys) and API routes
- `token-ui/src/app/api/gateway/[accessKeyId]/[...path]` — the proxy itself
- `token-ui/src/lib/crypto.ts` — credential encryption, secret hashing
- `token-ui/src/lib/providers.ts` — OpenAI/Gemini adapters (auth shape, usage/cost extraction)
- `token-ui/src/lib/telemetry.ts` — OpenTelemetry spans/metrics for every proxied call
- `token-ui/src/lib/rules.ts` — the rules engine: evaluates every active Rule, opens/updates/
  resolves its one Alert
- `token-ui/src/lib/ruleTypes.ts` — the 10 alert types' labels, example conditions, config
  fields, and defaults (shared by the engine and the `/alerts` form)
- `token-ui/src/instrumentation.ts` — starts the rules engine's 30s evaluation loop on boot
- `token-ui/prisma/schema.prisma` — Credential, AccessKey, Call, Metric, Rule, Alert
- `observability/otel-collector-config.yaml`, `observability/prometheus.yml`,
  `observability/grafana/` — the metrics/traces fan-out
- `agent/` — the example chatbot (see its own README)

## Known limitations (POC)

- No admin authentication on the UI/API — add one before this leaves a trusted network.
- The gateway buffers full responses; provider streaming (SSE) isn't passed through yet.
- "Daily" rules (token limit, API cost) use a rolling 24h window, not the calendar day.
- Spike/anomaly rules (input/output tokens, model usage) need at least one call in the baseline
  window to compare against — they won't false-positive on a cold start, but also won't fire
  until there's some history.
- Context-window checks only work for models in `token-ui/src/lib/providers.ts`'s lookup table;
  an unrecognized model is silently skipped, same as unknown-model cost estimation.
- A rule only ever holds one open Alert at a time by design; it notifies once when it opens and
  once when it resolves, not on every 30s tick while still breaching.
- `npm audit` still flags a moderate PostCSS advisory pulled in transitively by Next.js 15.5.29;
  the fix requires Next 16, which is a larger migration deferred for now (we don't process any
  user-supplied CSS, so exposure is low).
