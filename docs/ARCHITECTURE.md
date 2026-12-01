# Agent Observability Dashboard — Architecture & Design

As of: 2026-12-01

## Overview & Goals

The Agent Observability Dashboard is a single admin UI that holds every AI provider token, issues each engineer a proxy URL and secret instead of the real token, and automatically captures token use, latency, agent actions, and errors on every call that passes through it.

- Admins configure AI provider tokens once; engineers and their agents never see them, only an issued URL and secret
- Every call made through an issued URL is proxied to the real provider and logged automatically — no SDK or code change required in the agent itself
- One dashboard surfaces token/cost usage, latency, agent actions, and errors per issued key, per agent, per project
- A non-technical admin can issue, scope, and revoke keys, and set usage alerts, all from the same UI, without touching code or sharing a real token

## Scope: What Gets Monitored

For this phase, scope centers on everything visible at the gateway: every call an agent makes through its issued key.

| Dimension | What it covers | Example signals |
| --- | --- | --- |
| Agent actions / traces | Each call an agent makes through its issued key | Endpoint called, which key/agent, request and response, timestamp |
| Latency | How long each call takes | Per-call duration, p50/p95/p99, slow-call flags |
| Token consumption & cost | Usage per issued key | Input/output tokens, $ cost per call, per model, daily/monthly totals |
| Errors | What goes wrong | Provider errors, rate-limit hits, timeouts, auth failures |
| Agent performance insights | A rolled-up view of the above | Trends, anomalies, top-cost agents, most error-prone agents |

Infrastructure-level signals (e.g. the health of a pod an agent runs in) are a candidate for a later phase, noted under Open Questions.

## Architecture

A single gateway sits between every engineer's agent and the real AI providers, so credential-swapping and observability happen on the same path, for free.

```mermaid
flowchart TB
    Admin[Admin] -->|configures token| Vault[Credential Vault]
    Vault -->|issues URL + secret| Agent[Engineer's Agent]
    Vault -->|resolves key to real token| Gateway[Gateway / Proxy]
    Agent -->|calls issued URL| Gateway
    Gateway -->|forwards request| Provider[AI Provider]
    Gateway -->|logs latency, tokens, errors| Dashboard[Observability Dashboard]
```

Engineers never see the real token — only an issued URL and secret.

## Data Model

Six core entities, with the real token never stored alongside anything an engineer can read.

- **Credential** — an admin-configured real AI provider token: id, provider, encrypted_value, owner, created_at (visible only to admins)
- **AccessKey** — what's actually issued: id, credential_id, issued_url, secret (hashed), owner (engineer/team/agent), scope, status (active/revoked), created_at
- **Call** — one proxied request: id, access_key_id, endpoint, started_at, latency_ms, status (ok/error), error_code
- **Metric** — an aggregated timeseries value: access_key_id, metric_name (tokens, cost_usd, latency_ms, error_rate), value, timestamp
- **Rule** — a monitoring rule a non-technical owner configured: access_key_id, metric, condition, threshold, window, channel
- **Alert** — a rule firing: rule_id, triggered_at, value, status (open/acked/resolved)

## Request Flow

Every call is captured automatically, because every call has to go through the gateway to work at all.

1. An admin adds a real provider token once; it's stored encrypted in the Credential Vault and never shown again
2. The vault issues an AccessKey: a URL plus a secret, scoped to one engineer, team, or agent
3. The engineer's agent calls that issued URL with its secret — the same shape as calling the provider directly, so no provider SDK change is needed, only a different base URL and key
4. The Gateway authenticates the secret, resolves it to the real Credential, and forwards the request to the actual AI provider
5. On the response, the Gateway records latency, token counts, cost, and any error against that AccessKey, then returns the response to the engineer unchanged

Because step 5 happens on every single call with no opt-in, there's no missing data and nothing for an agent author to integrate.

## Non-Technical Configuration

An admin or team lead issues and watches keys from forms, never code or raw tokens.

**Issuing a key:** pick the provider/Credential, name the owner (a person, team, or agent), optionally cap it (spend per day, requests per minute), and the UI generates the URL and secret to hand over — the admin never retypes or shares the real token.

**Monitoring a key:** pick the key, then build a rule from dropdowns:

1. Which key or agent (pre-filled if they own only one)
2. Which metric — plain language ("Token spend today", "Latency", "Errors", "Requests per minute")
3. Condition and threshold ("is greater than", "drops below"), with units and sensible defaults pre-filled per metric
4. Time window ("in the last 15 minutes", "today", "this week")
5. Where to notify (email, Slack channel, SMS) and how often to re-notify if it stays triggered

Guardrails: every metric ships a recommended default threshold, so a blank form is already a sane rule; a preview ("this would have fired 3 times last week") shows before saving; a key can be paused or revoked instantly if it's misused, with no access to the real token required to do it.

## Alerting & Notifications

A rule firing becomes one deduplicated notification, not a flood.

- The rules engine evaluates each active Rule against incoming Metric data in near real time (per call) and on a schedule for slower checks (e.g. daily spend)
- A breach creates one open Alert; while it stays open, repeat breaches update it rather than creating duplicates, so owners get one notification plus a "still ongoing" nudge, not a flood
- Alerts render in-dashboard and fan out to the rule's configured channel(s) — email, Slack, SMS — carrying the key/agent name, metric, value vs. threshold, and a link straight to the offending calls
- An owner can acknowledge, resolve, or revoke the AccessKey directly from the notification, with no login-and-dig required

## Recommended Tech Stack

A boring, well-supported stack so the team can move fast.

| Layer | Choice | Why |
| --- | --- | --- |
| Gateway / Proxy | A reverse-proxy service (Node.js or Go) in front of each AI provider's API | Every call already has to pass through it, so observability and credential-swapping are free side effects |
| Credential storage | Encrypted at rest (e.g. KMS-backed column encryption, or a secrets manager/Vault) | Real tokens are never stored in plaintext or logged |
| Frontend | Next.js (React) + a component library | Fast to build forms/dashboards; SSR for a snappy first load |
| Event/metric store | PostgreSQL + TimescaleDB extension | One database for structured keys/rules/alerts and timeseries metrics |
| Rules engine | A scheduled worker (queue + cron) evaluating rules against the store | Decouples alert evaluation from gateway throughput |
| Notifications | Email (SMTP/provider) + Slack webhook + SMS provider | Covers the channels a non-technical owner is already watching |

## Phased Rollout & Open Questions

Ship the gateway and automatic capture first; alerting and polish follow.

1. **Phase 1** — Credential vault + gateway: admin adds tokens, issues AccessKeys, every proxied call auto-captures latency/tokens/errors into a read-only dashboard (no rules yet)
2. **Phase 2** — Rule builder + alerting: form-based rules, rules engine, notification channels, in-notification revoke
3. **Phase 3** — Deeper insights: anomaly detection, cost forecasting, per-agent performance scoring

Open questions:

- [ ] Which AI providers need to sit behind the gateway on day one (OpenAI, Anthropic, others)?
- [ ] Should infrastructure-level signals (e.g. the health of a pod an agent runs in) be added in a later phase?
- [ ] What spend/rate caps, if any, does an AccessKey need to enforce versus just report on?
- [ ] Do we already run a secrets manager (e.g. Vault), or should this build its own encrypted storage?

---

Live, editable version: https://claude.ai/artifact/RLphXjYoyULpCZ7NfYq7tq
