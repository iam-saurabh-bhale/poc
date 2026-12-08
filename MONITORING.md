# Monitoring

How this project is actually instrumented: which pieces run, why each one was chosen, how to
stand the whole thing up, and — specifically — what the OpenTelemetry Collector and Prometheus
each do in an AI agent monitoring setup like this one. For the credential-vault/gateway side of
the architecture (not monitoring), see [ARCHITECTURE.md](ARCHITECTURE.md); for day-to-day
operational notes (key rotation, webhook config, retention), see [README.md](README.md).

## The short version

Every call an engineer's agent makes goes through `token-ui`'s gateway. That one choke point is
where all telemetry is produced — nothing needs to be added to the agent itself. From there:

```mermaid
flowchart LR
    Agent["Engineer's Agent"] -->|"call"| GW{{"Gateway (token-ui)"}}
    GW -->|"traces + metrics, OTLP"| OTel["OTel Collector"]
    GW -->|"writes directly"| PG[("Postgres\nCall / Metric / Alert")]

    OTel -->|"traces, OTLP+auth"| Langfuse[("Langfuse Cloud")]
    OTel -->|"metrics, exposed for scrape"| Prom[("Prometheus")]
    Prom --> Grafana["Grafana\ndashboards + alerts"]
    PG --> Dash["token-ui's own\nDashboard + /alerts"]
```

Two independent monitoring paths read from the same underlying calls:

| Path | Built from | What it's for |
|---|---|---|
| `token-ui` Dashboard + `/alerts` | Postgres, written directly by the gateway | Built in, zero setup, the business view (cost/tokens/errors per owner) |
| OTel Collector → Prometheus/Grafana, and → Langfuse | OTLP, emitted by the gateway | Ops-style metrics + alerting (Grafana), and prompt/response-level trace inspection (Langfuse) — needs the `observability/` stack running |

## Why an OpenTelemetry Collector, specifically

The gateway could have pushed metrics straight to Prometheus and traces straight to Langfuse
itself. Instead it emits one thing — plain OTLP — to a Collector, and the Collector fans that out.
That indirection buys three things:

1. **The app never holds third-party credentials.** Langfuse needs a public/secret key pair to
   accept traces. If `token-ui` called Langfuse directly, it would have to hold that key. Instead,
   only the Collector does (`basicauth/langfuse` extension in
   [observability/otel-collector-config.yaml](observability/otel-collector-config.yaml)) —
   rotating a Langfuse key means restarting the Collector, never touching the app or its
   deployment.
2. **Vendor neutrality.** OTLP is a standard wire format. Swapping Langfuse for another LLM
   observability backend, or adding a second one, is a Collector config change (add an exporter to
   the `traces` pipeline) — zero code changes in `token-ui`.
3. **One instrumentation point, multiple backends, no double-emitting from the app.** The same
   OTLP stream is split into two pipelines inside the Collector config — traces go to Langfuse,
   metrics go to Prometheus — without the app needing to know or care that there are two
   consumers.

This project uses `otel/opentelemetry-collector-contrib` (not the smaller "core" image) because
the `basicauth` extension used for Langfuse auth, and the `prometheus` exporter used to expose
metrics for scraping, both live in the `-contrib` distribution, not core.

### What it's actually configured to do here

From [observability/otel-collector-config.yaml](observability/otel-collector-config.yaml):

- **Receives** OTLP over HTTP (`:4318`) and gRPC (`:4317`) — `token-ui` sends over HTTP.
- **Traces pipeline**: `otlp` receiver → `batch` processor → `otlphttp/langfuse` exporter
  (authenticated via the `basicauth/langfuse` extension, which reads
  `LANGFUSE_PUBLIC_KEY`/`LANGFUSE_SECRET_KEY` from its own environment) → Langfuse Cloud. A
  `debug` exporter also runs alongside it, so trace activity is visible in `kubectl logs`/
  `docker compose logs otel-collector` even with no Langfuse keys set.
- **Metrics pipeline**: `otlp` receiver → `batch` processor → `prometheus` exporter, which doesn't
  push anywhere — it exposes an HTTP endpoint (`:8889/metrics`) in Prometheus's own scrape format,
  for Prometheus to pull from. The same `debug` exporter runs here too.

No Langfuse keys configured → the traces pipeline just logs 401s trying to export; the metrics
pipeline is entirely unaffected, since it doesn't depend on Langfuse at all.

## Why Prometheus, specifically

Prometheus is the thing that actually turns a stream of individual metric events into the numbers
a dashboard or alert rule can use — rates, percentiles, sums over a time window. Three reasons
it's the natural fit for this kind of monitoring:

1. **Pull-based scraping fits a Collector that's already exposing metrics.** Prometheus polls
   `otel-collector:8889/metrics` on a fixed interval (`scrape_interval: 15s` in
   [observability/prometheus.yml](observability/prometheus.yml)) rather than needing the app to
   push to it — one scrape target, no credentials, no delivery retries to manage.
2. **PromQL is built for exactly these questions.** "What's the p95 latency over the last 5
   minutes" or "what % of calls errored in the last 15 minutes" are one-line queries
   (`histogram_quantile(...)`, `rate(...)`) — the kind of math that's awkward to hand-roll against
   raw log lines or a plain counter in a general-purpose database.
3. **It's Grafana's native data source**, and the de facto standard this whole industry has
   converged on for exactly this metrics-and-alerting layer — so every Grafana dashboard/alert
   panel in this project, and most observability tutorials/examples you'd find for *any* stack,
   speak PromQL.

### What it's actually scraping here

One job, one target (from [observability/prometheus.yml](observability/prometheus.yml)):
```yaml
scrape_configs:
  - job_name: otel-collector
    static_configs:
      - targets: ["otel-collector:8889"]
```
That's it — there's no other scrape target (no node/pod resource metrics, no Postgres exporter).
Every number Grafana shows ultimately comes from this one endpoint, which only ever carries what
`token-ui`'s gateway chose to emit (see the metrics table below) — nothing else in the stack is
currently instrumented.

## The metrics actually emitted

All six are defined in [token-ui/src/lib/telemetry.ts](token-ui/src/lib/telemetry.ts), recorded
once per gateway call in the gateway route
([token-ui/src/app/api/gateway/[accessKeyId]/[...path]/route.ts](token-ui/src/app/api/gateway/%5BaccessKeyId%5D/%5B...path%5D/route.ts)):

| Metric | Type | Labels | Recorded when |
|---|---|---|---|
| `gateway_calls_total` | Counter | `owner`, `provider`, `status` | Every call that reaches the gateway (not on auth failure — see below) |
| `gateway_call_latency` (→ `_milliseconds_bucket/_sum/_count` as scraped) | Histogram | `owner`, `provider`, `status` | Every call, end-to-end latency |
| `gateway_call_tokens_total` | Counter | `owner`, `provider`, `status` | Any call with input/output tokens > 0 |
| `gateway_call_cost_usd_total` | Counter | `owner`, `provider`, `status` | Only when the model has a pricing-table entry (see the gap below) |
| `gateway_call_cost_unknown_total` | Counter | `owner`, `provider`, `model` | A call consumed tokens but has **no** pricing-table entry — added specifically so an unpriced model shows up instead of silently contributing $0 |
| `gateway_call_errors_total` | Counter | `owner`, `provider`, `status`, `error_code` | Any call where the upstream provider returned a non-2xx |
| `gateway_auth_failures_total` | Counter | `owner`, `provider`, `reason` (`bad_secret`/`revoked`) | A request is rejected before it ever reaches the provider — these do **not** increment `gateway_calls_total`/`gateway_call_errors_total`, only this one |
| `gateway_guardrail_flags_total` | Counter | `owner`, `provider`, `direction` (`request`/`response`), `category` (`pii`/`secret_leak`/`prompt_injection`), `signal` (specific pattern id) | A regex/keyword match in [token-ui/src/lib/guardrails.ts](token-ui/src/lib/guardrails.ts) — scanned on every call's prompt and response text, informational only (never blocks the call) |

## Grafana: dashboards and alerts

One provisioned dashboard, **Agent Gateway** (uid `agent-gateway`,
[observability/grafana/dashboards/gateway.json](observability/grafana/dashboards/gateway.json)),
with 8 panels: calls/min by status, p95 latency by provider, error rate, auth failures by reason,
tokens/min by owner, cost (last 1h) by owner, calls with unknown cost by model, and guardrail flags
per minute by category.

6 alert rules are provisioned alongside it
([observability/grafana/provisioning/alerting/rules.yml](observability/grafana/provisioning/alerting/rules.yml)),
each linked to its matching panel (visible from that panel's **Edit → Alert** tab, not just
Grafana's standalone Alerting section):

| Alert | Condition |
|---|---|
| High gateway error rate | > 20% over 15m, sustained 5m |
| High gateway p95 latency | > 5s, sustained 5m, per provider |
| Gateway auth failures detected | any in a 5m window, per reason |
| Hourly cost over budget, by owner | > $5/hour (placeholder — tune to your real budget) |
| No gateway traffic | 0 calls in 15m (liveness check) |
| Guardrail flags detected | any in a 5m window, per category/direction |

They currently fire into Grafana's **built-in default contact point** only (visible in the
Alerting UI, no external delivery) — wire up a real one (Slack, email, PagerDuty, …) under
**Alerting → Contact points** if you want notifications outside Grafana itself.

## Guardrail scan (PII, secret leakage, prompt injection)

Every call's prompt and response text is scanned in the gateway route itself
([token-ui/src/lib/guardrails.ts](token-ui/src/lib/guardrails.ts)) — plain regex/keyword matching,
no external moderation API call, so it adds no real latency and no third-party dependency:

- **PII**: email addresses, US SSN-shaped strings, credit-card-shaped numbers (Luhn-checked, so a
  random 16-digit order ID doesn't trip it).
- **Secret leakage**: OpenAI-shaped (`sk-...`) and AWS-shaped (`AKIA...`) key patterns — catches a
  credential accidentally pasted into a prompt.
- **Prompt injection / jailbreak**: a keyword/phrase list ("ignore previous instructions", "reveal
  your system prompt", "jailbreak", etc.).

A match never blocks or alters the call — it's purely a monitoring signal: it increments
`gateway_guardrail_flags_total` (feeding the "Guardrail flags per minute" panel and its alert) and
is recorded as a `"direction:category:id"` string (e.g. `"request:pii:email"`) in the new `Call.flags`
column, so a flagged call can be looked up after the fact.

### Adding your own flagged words or phrases — no coding background needed

The whole list of things it looks for lives in one place:
[token-ui/src/lib/guardrails.ts](token-ui/src/lib/guardrails.ts), in a block that starts like this:

```ts
const PATTERNS: Pattern[] = [
  { id: "email", category: "pii", regex: /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/ },
  { id: "ssn", category: "pii", regex: /\b\d{3}-\d{2}-\d{4}\b/ },
  ...
```

Each line is one thing it watches for. To add your own, copy an existing line, paste it right
above the closing `];`, and change three things:

1. **`id`** — a short name for your own reference, lowercase with underscores (e.g.
   `"our_product_codename"`). Must be different from every other `id` already in the list.
2. **`category`** — must be exactly one of `"pii"`, `"secret_leak"`, or `"prompt_injection"` (pick
   whichever fits; it only affects how the match is labeled on the dashboard, not the matching
   itself).
3. **`regex`** — the word or phrase to watch for, between the two `/` slashes. For a plain word or
   phrase (no symbols), just type it as-is — you don't need to know regex syntax for this part.
   Add `i` right after the closing `/` (as the other lines do) so it matches regardless of
   capitalization.

For example, to flag any mention of an internal project codename:

```ts
  { id: "our_product_codename", category: "secret_leak", regex: /project nightingale/i },
```

Things to avoid, since they have special meaning in this kind of pattern and would need escaping
to use literally: `. * + ? ( ) [ ] { } ^ $ \ |`. If the phrase you want to flag contains any of
those (say, a product name with a `+` in it), ask an engineer to add that one line for you rather
than guessing — everything else in this guide is safe to do yourself.

**After saving the file, it still needs to be shipped** — this is a code file, not a live setting,
so nothing changes until someone rebuilds the `token-ui` image and redeploys it (see
[k8s/README.md](k8s/README.md) for the exact rebuild/push/rollout commands, or `docker compose up
-d --build web` for the Docker Compose setup). If that last part isn't something you do yourself,
hand the edited file to whoever deploys the project — the content change itself needs no further
review from them, since it only ever adds a monitoring flag and can't break or block anything.

Once it's deployed, matches on your new phrase show up the same way as the built-in ones: in the
"Guardrail flags per minute, by category" Grafana panel, its alert, and on the `flags` field of
the matching `Call` row.

## `token-ui`'s own Dashboard + `/alerts` (the non-Grafana path)

This is the path that needs no `observability/` stack at all — it reads straight from Postgres,
written directly by the gateway on every call (the `Call` and `Metric` tables).

- **Dashboard** (`/`) — calls, latency, tokens, cost, errors, per access key/owner, last 24h.
- **Alerts** (`/alerts`) — a form-based rule builder with 10 rule types (token consumption, daily
  token limit, API cost, input/output token spikes, 429 rate, context-window pressure, model-usage
  anomaly, budget forecast, agent-loop detection — see
  [token-ui/src/lib/ruleTypes.ts](token-ui/src/lib/ruleTypes.ts)). A background worker
  ([token-ui/src/instrumentation.ts](token-ui/src/instrumentation.ts)) evaluates active rules every
  30s; a breach opens one Alert and updates it on repeat breaches rather than spamming duplicates,
  and fans out to Slack (per-rule webhook, or the `SLACK_WEBHOOK_URL` org-wide default).
- Data retention: a separate hourly job prunes `Call`/`Metric` rows (and resolved `Alert`s) older
  than `DATA_RETENTION_DAYS` (default 30) — open Alerts are kept regardless of age.

This path and the Grafana path are genuinely independent — either can be down without affecting
the other, since they read from different stores (Postgres vs. Prometheus) fed by different write
paths (direct DB write vs. OTLP).

## Setup

### Docker Compose

Already wired in [docker-compose.yml](docker-compose.yml) — `otel-collector`, `prometheus`, and
`grafana` all start with the stack:
```bash
docker compose up -d
```
- Set `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_OTLP_ENDPOINT` in the repo root's
  `.env` if you want traces in Langfuse (optional — see
  [README.md](README.md#where-langfuse-is-used-and-how-to-update-its-keys)).
- Grafana: http://localhost:3001 (anonymous admin access enabled for local use).
- Prometheus: http://localhost:9090.
- Changed the Langfuse env vars after the stack is already up? `docker compose up -d
  otel-collector` (a plain `restart` won't pick up an edited `.env`).

### Kubernetes

```bash
kubectl apply -f k8s/00-namespaces.yaml
kubectl apply -f k8s/observability/
./k8s/scripts/configure-env.sh   # prompts for the Langfuse keys + Grafana admin password
```
- Grafana: NodePort `30002`. Prometheus: NodePort `30003`. The Collector has **no** NodePort — it's
  only reachable inside the cluster (`otel-collector.observability.svc.cluster.local`), which is
  how `token-ui`'s `OTEL_EXPORTER_OTLP_ENDPOINT` config points at it cross-namespace.
- Editing `observability/otel-collector-config.yaml` or `observability/prometheus.yml` directly
  does nothing on its own in Kubernetes — those files are copied into ConfigMaps
  (`k8s/observability/01-otel-collector.yaml`, `02-prometheus.yaml`); re-apply the matching
  manifest and restart the Deployment after any edit.
- Same for the Grafana dashboard/alerting provisioning files under `observability/grafana/` — the
  k8s copy lives in `k8s/observability/03-grafana.yaml`.

### Confirming it's actually working

1. Send one call through the gateway (chat through `agent/`, or `curl` it directly).
2. `kubectl logs -n observability -l app=otel-collector --tail=20` (or `docker compose logs
   otel-collector`) — the `debug` exporter logs every trace/metric batch it receives, so you'll
   see activity immediately even before checking Prometheus/Grafana/Langfuse.
3. Prometheus: http://localhost:9090/graph (or the NodePort) → query `gateway_calls_total` →
   should return a result.
4. Grafana: open the **Agent Gateway** dashboard → panels should populate within ~15–30s
   (scrape interval).

## Known gaps worth knowing about

- **Cost estimates depend on a hardcoded pricing table**
  ([token-ui/src/lib/providers.ts](token-ui/src/lib/providers.ts)) that goes stale as providers
  ship new models or retire old ones. A model missing from it doesn't error — it silently
  contributes nothing to `gateway_call_cost_usd_total`, which is exactly the scenario the "Calls
  with unknown cost, by model" panel and `gateway_call_cost_unknown_total` metric exist to catch.
  Keep that table updated, or treat that panel as "these owners'/models' real spend isn't being
  tracked at all."
- **`dailyCapUsd`/`rpmCap` on an Access Key are not enforced** — they're stored fields that feed
  `token-ui`'s own rules engine (which *alerts* on a breach), but nothing in the gateway route
  blocks a request for exceeding them. Treat them as a budget alert threshold, not a hard limit.
- **Provider model drift isn't actively health-checked.** A provider deprecating a model (as
  happened with Gemini's 1.5 line) breaks calls with no code change on this project's side — the
  error rate/auth-failure alerts will eventually surface it as a spike, but there's no synthetic
  "ping this configured model" check that would catch it immediately.
- **Grafana alerts have no external delivery configured out of the box** — they're visible in
  Grafana's UI only until a real contact point (Slack, etc.) is wired up.
- **The guardrail scan is regex/keyword-only, not a real classifier** — it catches the exact
  patterns in [guardrails.ts](token-ui/src/lib/guardrails.ts) and nothing phrased differently (a
  reworded jailbreak attempt, PII in a non-matching format). Expect both false positives (noisy)
  and false negatives (missed) — treat it as a cheap tripwire, not a guarantee, and reach for a
  real moderation/classification API if you need one.
