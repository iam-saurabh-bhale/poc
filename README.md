# Agent Observability Dashboard

Phases 1 and 2 of the plan in [ARCHITECTURE.md](ARCHITECTURE.md): a credential vault + gateway
that issues engineers a URL and secret instead of a real AI provider token, captures every
proxied call's latency, tokens, cost, and errors automatically, and lets a non-technical owner
configure alerts on any of that from a form. For how the monitoring stack itself is instrumented
and configured — not just what it shows — see [MONITORING.md](MONITORING.md).

Four folders, one per concern:

- **[token-ui/](token-ui/)** — the admin UI (Next.js + Postgres): save provider Credentials,
  issue/revoke Access Keys, the gateway/proxy, the dashboard, and the alert rule builder.
- **[agent/](agent/)** — an example client: a chatbot that talks through the gateway instead of
  a real provider, proving the "just a different URL + key" pitch.
- **[observability/](observability/)** — the OpenTelemetry Collector, Prometheus, and Grafana
  config that call-level telemetry fans out to.
- **[k8s/](k8s/)** — Kubernetes manifests for the same three components, one namespace each.

## Architecture

```mermaid
flowchart TB
    Admin(["Admin"]) -->|"1 saves real token"| Vault[("Credential Vault<br/>encrypted at rest")]
    Admin -->|"2 issues URL + secret"| AK["Access Key"]
    AK -.->|"handed to"| EngAgent["Engineer's Agent<br/>(agent/)"]

    EngAgent -->|"3 calls issued URL + secret"| GW{{"Gateway / Proxy<br/>(token-ui)"}}
    Vault -->|"resolves key to real token"| GW
    GW -->|"4 forwards request"| Provider[("AI Provider<br/>OpenAI / Gemini")]
    Provider -->|"response"| GW
    GW -->|"response, unchanged"| EngAgent

    GW -->|"5 logs latency / tokens / cost / errors"| DB[("Postgres")]
    DB --> Dash["Dashboard"]
    DB --> RulesEngine["Rules Engine<br/>(30s loop)"]
    RulesEngine -->|"opens / updates / resolves"| AlertsUI["Alerts"]
    AlertsUI -.->|"webhook on open/resolve"| Slack[/"Slack, or any webhook"/]

    GW -->|"OTel traces + metrics"| Collector["OTel Collector<br/>(observability/)"]
    Collector -->|"traces"| Langfuse[("Langfuse Cloud")]
    Collector -->|"metrics"| Prom[("Prometheus")]
    Prom --> Grafana["Grafana Dashboards"]
```

**Flow, for one call:**

1. An admin saves a real provider token once, in `/credentials` — it's encrypted at rest and
   never shown in full again.
2. The admin issues an Access Key in `/access-keys` — a URL + secret, shown in full exactly once.
3. The engineer's agent (or the example one in `agent/`) calls that URL with that secret — same
   shape as calling the provider directly, so no SDK code changes, only the `baseURL`/`apiKey`.
4. The gateway authenticates the secret, resolves it to the real Credential, and forwards the
   request to the actual provider, returning the response unchanged.
5. On every call, the gateway writes a `Call` + `Metric` row to Postgres (latency, tokens, cost,
   status) **and** emits an OpenTelemetry span + metrics to the Collector.
6. The Collector fans that out: traces to **Langfuse Cloud**, metrics to **Prometheus** (scraped
   by **Grafana**).
7. A background loop in `token-ui` re-evaluates every active alert Rule against the Postgres data
   every 30s, opening/updating/resolving one Alert per rule and POSTing to its webhook (e.g.
   Slack) on open/resolve.

**Does an engineer's agent talk to the AI provider directly, or through our URL?** Always through
our URL — never directly, and it has no way to. It's only ever handed the issued gateway URL +
secret (step 2), never the real provider token, which lives encrypted in Postgres and is only
ever decrypted server-side, in memory, for the instant it takes the gateway to attach it to the
outbound request in step 4. The agent can't skip the gateway even if it wanted to: it simply
doesn't have anything to call the provider with. From the agent's point of view a call looks
identical to calling the provider directly — same request/response shape, same SDK, just a
different `baseURL` — so this holds for `agent/`'s example chatbot and for any other client
pointed at an issued key.

## What's used for which kind of monitoring

| Tool | What it's for | Reads from |
|---|---|---|
| **Dashboard** (`token-ui` `/`) | The business view: calls, latency, tokens, cost, errors — per access key/owner, last 24h | Postgres (`Call`, `Metric`) |
| **Alerts** (`token-ui` `/alerts`) | Threshold/anomaly alerting on that same data — the 10 rule types in [ARCHITECTURE.md](ARCHITECTURE.md) | Postgres, via the rules engine |
| **Langfuse Cloud** | Prompt/response-level call inspection — drilling into one specific call's trace | OTel traces, via the Collector |
| **Prometheus + Grafana** | Ops-style dashboards and ad-hoc PromQL — rates, percentiles, time series across all calls | OTel metrics, via the Collector |

The Dashboard/Alerts path and the Prometheus/Grafana path are two independent views of the same
underlying calls — one is built into `token-ui` and needs no setup, the other needs the
`observability/` stack running. Langfuse is the only one of the four that needs its own
account/keys (below); the rest work out of the box.

Grafana also comes with its own provisioned alert rules (independent of `token-ui`'s own
`/alerts` rules above), one per panel on the Agent Gateway dashboard that's actually
alert-worthy: high error rate, high p95 latency, auth failures, hourly cost over budget by
owner, no traffic in 15+ minutes, and guardrail flags detected (below). See
[observability/grafana/provisioning/alerting/rules.yml](observability/grafana/provisioning/alerting/rules.yml)
— view/silence them under Grafana's own **Alerting** section. They fire into Grafana's built-in
default contact point only; wire up a real one (e.g. Slack) under Alerting > Contact points if
you want delivery outside the UI.

The dashboard also has a **"Calls with unknown cost, by model"** panel. `token-ui`'s cost
estimate only works for models listed in `providers.ts`' hardcoded pricing tables — a call
through a model that isn't listed (a newly released one, for instance) silently contributes
nothing to the Cost panel instead of erroring, which undercounts real spend with no visible
sign. This panel surfaces exactly those calls (`gateway_call_cost_unknown_total`, emitted from
`token-ui/src/lib/telemetry.ts`), by model name, so an untracked model shows up here instead of
just vanishing from the budget picture.

Every call's prompt/response text is also scanned for PII, leaked secrets, and prompt-injection
phrasing — purely a monitoring signal, never blocking a call. See
[MONITORING.md](MONITORING.md#guardrail-scan-pii-secret-leakage-prompt-injection) for the full
detail, including how to add your own flagged words/phrases with no coding background, and the
**"Guardrail flags per minute, by category"** panel/alert that surface a match.

## Where Langfuse is used, and how to update its keys

Langfuse only ever sees **traces** (one per gateway call, for prompt/response inspection) — never
metrics, and never a real provider token. The call path is:

```
token-ui (web) --OTLP--> otel-collector --OTLP, Basic Auth--> Langfuse Cloud
```

`token-ui` just emits plain OTLP to the Collector (`token-ui/src/lib/telemetry.ts`). The Collector
is the only thing that ever holds the Langfuse keys — it authenticates to Langfuse itself, via
the `basicauth/langfuse` extension in `observability/otel-collector-config.yaml`. This is why
rotating a Langfuse key never touches `token-ui` at all, only the Collector.

**To update `LANGFUSE_PUBLIC_KEY` / `LANGFUSE_SECRET_KEY` (and `LANGFUSE_OTLP_ENDPOINT` if your
project is in a different region):**

- Get them from Langfuse: Project Settings → API Keys (the two keys), and Project Settings →
  Integrations → OpenTelemetry (the exact OTLP host — US vs EU Langfuse Cloud differ).
- **Docker Compose:** edit the three `LANGFUSE_*` lines in the repo root's `.env`, then
  `docker compose up -d otel-collector` to recreate it with the new values (a plain `restart`
  reuses the old ones — `up -d` is what picks up an edited `.env`).
- **Kubernetes:** run `k8s/scripts/configure-env.sh` — it prompts for all three (showing what's
  already set) and offers to roll out a restart of `otel-collector` for you. They land in the
  `observability-secrets` Secret in the `observability` namespace.

Leaving them blank is fine — the Collector just logs a 401 trying to export traces, while
everything else (the gateway, the Dashboard, Alerts, Prometheus/Grafana) keeps working.

*(A real AI provider token — OpenAI/Gemini — is a separate thing, managed in `/credentials`, not
here; see [ARCHITECTURE.md](ARCHITECTURE.md) for that flow.)*

### How to actually use Langfuse, once keys are set

1. **Confirm traces are arriving.** Send a chat through the agent, then:
   - Check the Collector isn't erroring: its logs should show no `401`s trying to export traces.
   - Open your Langfuse project → **Traces**. A new row should appear within a few seconds of
     the call.
2. **Read a prompt/response.** Click a trace in the list → in its detail view, click the
   observation typed **GENERATION** (the actual LLM call, as opposed to wrapper spans) → its
   **Input**/**Output** panels show the exact prompt sent (system prompt + messages) and the
   full response text, alongside token counts and Langfuse's own cost estimate. For this
   project's gateway, a trace usually has exactly one generation, so you land on it almost
   immediately.
3. **Other views worth knowing:**
   - **Sessions** — a multi-turn conversation's traces strung together, if you tag calls with a
     session id.
   - **Users** — traces grouped by a user identifier (map this to an access key's `owner` if you
     want per-engineer views).
   - **Scores** — quality/eval ratings attached to a trace, manual or automated — tracks response
     *quality* over time, not just success/failure.
4. **The habit this project is built around**: Grafana is where you notice something's wrong
   (an alert fires, a rate spikes); Langfuse is where you go next to see *why* — filter Traces by
   time range or status, open the failing ones, read the actual prompt/response. See "What's
   used for which kind of monitoring" above for the full split across all four views.

One independent benefit worth calling out: Langfuse's cost/token figures come from its own
model-pricing data, not `token-ui`'s hardcoded tables in `providers.ts` — so it won't share the
same blind spot where a model missing from that table silently shows as unpriced (see the
"Calls with unknown cost" Grafana panel above for that specific gap).

## Where to update the Slack (or other) alert webhook

Two levels, either or both:

- **Per rule** (works everywhere, no restart): open `/alerts`, create or edit a rule, and paste
  the webhook URL into its own "Notify via webhook" field. That rule uses only this one.
- **Org-wide default** (used by any rule that leaves its own webhook blank) — the
  `SLACK_WEBHOOK_URL` env var on `token-ui`:
  - **Docker Compose:** set `SLACK_WEBHOOK_URL` in the repo root's `.env`, then
    `docker compose up -d web` to recreate it with the new value.
  - **Kubernetes:** run `k8s/scripts/configure-env.sh` — it prompts for it (showing what's
    already set) alongside the other `token-ui` values, and offers to roll out a restart of
    `web` for you. It lands in the `token-ui-secrets` Secret.

Any webhook URL that accepts a JSON POST works, not just Slack's incoming-webhook format — the
payload is `{"text": "...", "ruleId": "...", "type": "...", "kind": "opened"|"resolved"}`.

## How long data lives in Postgres

`Call` and `Metric` rows (one of each per proxied call) and resolved `Alert`s are deleted by a
background job once they're older than `DATA_RETENTION_DAYS` (default 30) — open Alerts are kept
regardless of age, since they represent a still-active issue, not history. `Rule`, `Credential`,
and `AccessKey` rows are config, not time-series data, and are never pruned.

- Runs once on boot and then every hour (`token-ui/src/lib/retention.ts`, started from
  `instrumentation.ts`); only logs when it actually deletes something.
- **Docker Compose:** set `DATA_RETENTION_DAYS` in the repo root's `.env` or `token-ui/.env`,
  then recreate `web` for the change to take effect.
- **Kubernetes:** edit `DATA_RETENTION_DAYS` in `k8s/token-ui/02-web.yaml`'s `token-ui-config`
  ConfigMap and re-apply.
- It's a hard delete — no export/archival first. If you need the history kept longer for some
  reason (compliance, analysis), increase `DATA_RETENTION_DAYS` or pull from Grafana/Langfuse
  instead, which keep their own history independently of this.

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
safe to re-run any time you need to rotate one. `web`, `agent`, `grafana`, and `prometheus` are
all `NodePort` Services there (30000–30003).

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

- `token-ui/src/app` — pages (dashboard, credentials, access keys, alerts) and API routes
- `token-ui/src/app/api/gateway/[accessKeyId]/[...path]` — the proxy itself
- `token-ui/src/lib/crypto.ts` — credential encryption, secret hashing
- `token-ui/src/lib/providers.ts` — OpenAI/Gemini adapters (auth shape, usage/cost extraction)
- `token-ui/src/lib/telemetry.ts` — OpenTelemetry spans/metrics for every proxied call (emitted
  to the Collector; see "Where Langfuse is used" above)
- `token-ui/src/lib/rules.ts` — the rules engine: evaluates every active Rule, opens/updates/
  resolves its one Alert
- `token-ui/src/lib/ruleTypes.ts` — the 10 alert types' labels, example conditions, config
  fields, and defaults (shared by the engine and the `/alerts` form)
- `token-ui/src/lib/retention.ts` — prunes old Call/Metric rows and resolved Alerts (see "How
  long data lives in Postgres" above)
- `token-ui/src/instrumentation.ts` — starts the rules engine's 30s loop and the hourly
  retention sweep on boot
- `token-ui/prisma/schema.prisma` — Credential, AccessKey, Call, Metric, Rule, Alert
- `observability/otel-collector-config.yaml` — the Collector's own config, including the
  `basicauth/langfuse` extension that holds the Langfuse keys
- `observability/prometheus.yml`, `observability/grafana/` — the metrics side of the fan-out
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
