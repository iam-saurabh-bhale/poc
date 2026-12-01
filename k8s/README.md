# Kubernetes manifests

A straight translation of the root [docker-compose.yml](../docker-compose.yml) into three
namespaces — one per folder, matching the repo's own [agent/](../agent/), [observability/](../observability/),
and [token-ui/](../token-ui/):

| Namespace | Contains |
|---|---|
| `token-ui` | `web` (the Next.js app) + `db` (Postgres) |
| `observability` | `otel-collector`, `prometheus`, `grafana` |
| `agent` | `agent` (the example chatbot) |

Cross-namespace calls go through each Service's cluster-DNS name, e.g. `web` reaches the
collector at `otel-collector.observability.svc.cluster.local:4318`.

## 1. Build and load the images

No registry is assumed — `web` and `agent` build from this repo and need loading into whatever
cluster you're using before their Deployments can start:

```bash
docker build -t poc-web:local ../token-ui
docker build -t poc-agent:local ../agent

# kind:
kind load docker-image poc-web:local poc-agent:local

# minikube:
minikube image load poc-web:local
minikube image load poc-agent:local
```

(Postgres, the Collector, Prometheus, and Grafana all pull their public images directly — nothing
to build for those.)

## 2. Configure secrets/config

```bash
./scripts/configure-env.sh
```

Interactively creates/updates the Secrets and ConfigMaps every component reads its env vars
from (encryption key, Postgres password, Langfuse keys, Grafana admin password, Slack webhook,
and — optionally — the agent's gateway URL/secret). Safe to re-run any time you need to rotate
one of these: press Enter on a prompt to keep what's already there. It also offers to roll out
a restart of the affected Deployments at the end, since a running pod doesn't pick up a changed
Secret/ConfigMap on its own.

## 3. Apply everything

```bash
kubectl apply -f 00-namespaces.yaml
kubectl apply -f observability/
kubectl apply -f token-ui/
kubectl apply -f agent/
```

(Order matters a little: the namespaces need to exist first, but `configure-env.sh` already
applies those — so if you ran step 2 first, you can just run the three `kubectl apply -f <dir>/`
lines.)

## 4. Reach it

Nothing is exposed outside the cluster on purpose (no assumptions about your Ingress/LoadBalancer
setup) — port-forward instead:

```bash
kubectl port-forward -n token-ui svc/web 3000:3000
kubectl port-forward -n agent svc/agent 3300:3300
kubectl port-forward -n observability svc/grafana 3001:3000
kubectl port-forward -n observability svc/prometheus 9090:9090
```

Then: http://localhost:3000 (app), http://localhost:3300 (agent chat), http://localhost:3001
(Grafana), http://localhost:9090 (Prometheus) — same URLs as the Docker Compose setup.

## Notes

- The web and Postgres Deployments reuse the same `docker-entrypoint.sh` that runs
  `prisma migrate deploy` on container start, so schema migrations apply automatically on
  rollout — no separate migration Job.
- The ConfigMaps under `observability/` are copies of the files in `../../observability/` — if
  you edit those, update the matching ConfigMap `data:` block to match.
- `agent`'s Secret/ConfigMap are both marked `optional: true` in its Deployment — it starts fine
  unconfigured (same as Docker Compose) and can be set up later from its own Settings panel.
- No admin authentication, resource limits, NetworkPolicies, or PodDisruptionBudgets are set —
  this is a direct POC translation of the Compose file, not a hardened deployment.
