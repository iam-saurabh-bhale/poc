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

## 1. Build and push the images

The manifests point at ECR, in the same account/region as the EKS cluster this was built
against (`652053589787.dkr.ecr.ap-south-1.amazonaws.com`). To rebuild and repush after a code
change:

```bash
REGION=ap-south-1
REGISTRY=652053589787.dkr.ecr.ap-south-1.amazonaws.com

docker build -t "$REGISTRY/poc-web:latest" ../token-ui
docker build -t "$REGISTRY/poc-agent:latest" ../agent

aws ecr get-login-password --region "$REGION" | docker login --username AWS --password-stdin "$REGISTRY"
docker push "$REGISTRY/poc-web:latest"
docker push "$REGISTRY/poc-agent:latest"
```

An EKS node's own IAM role can already pull from ECR in the same account — no image-pull Secret
needed. Pointed at a different cluster/account instead, either repoint the two `image:` fields
in `token-ui/02-web.yaml` and `agent/01-agent.yaml` at your own registry, or skip a registry
entirely and load the images straight into a local cluster:

```bash
docker build -t poc-web:local ../token-ui
docker build -t poc-agent:local ../agent

# kind:
kind load docker-image poc-web:local poc-agent:local
# minikube:
minikube image load poc-web:local && minikube image load poc-agent:local
```

(Postgres, the Collector, Prometheus, and Grafana all pull their public images directly — nothing
to build for those.)

### minikube without a local image load: Amazon ECR Public

A minikube node has no AWS IAM role, so a pull straight from the private ECR registry above fails
with `no basic auth credentials` — unlike EKS, there's no credential-free path to a private
repository. If you'd rather not load images into the node yourself (previous section), push
them to [Amazon ECR Public](https://docs.aws.amazon.com/AmazonECR/latest/public/what-is-ecr.html)
instead — a separate, anonymously-pullable registry (`public.ecr.aws`), one-time setup:

```bash
aws ecr-public create-repository --repository-name poc-web --region us-east-1
aws ecr-public create-repository --repository-name poc-agent --region us-east-1
```

Then build and push (replace `<alias>` with the alias AWS assigned your registry, shown in the
`create-repository` output's `repositoryUri`):

```bash
aws ecr-public get-login-password --region us-east-1 | docker login --username AWS --password-stdin public.ecr.aws

docker build -t public.ecr.aws/<alias>/poc-web:latest ../token-ui
docker build -t public.ecr.aws/<alias>/poc-agent:latest ../agent
docker push public.ecr.aws/<alias>/poc-web:latest
docker push public.ecr.aws/<alias>/poc-agent:latest
```

Then point the two Deployments at the public images instead of the private-ECR ones — update the
`image:` field in `token-ui/02-web.yaml` and `agent/01-agent.yaml` to
`public.ecr.aws/<alias>/poc-web:latest` / `poc-agent:latest`, and `kubectl apply` them again.

**Note:** anyone with the URL can pull from `public.ecr.aws` — there's no access control on a
public repository, unlike the private one. Fine for a POC; reconsider before using this path for
anything with proprietary code baked into the image.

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

All four are `NodePort` Services — reachable at `http://<any-node-IP>:<nodePort>`, if your nodes
are network-reachable and their security group allows the port in:

| Service | nodePort |
|---|---|
| `web` (token-ui) | 30000 |
| `agent` | 30001 |
| `grafana` (observability) | 30002 |
| `prometheus` (observability) | 30003 |

Find a node's IP with `kubectl get nodes -o wide`. Or, if you'd rather not open a NodePort,
port-forward instead:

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
