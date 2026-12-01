#!/usr/bin/env bash
# Interactively create/update the Secrets and ConfigMaps every component
# reads its env vars from. Safe to re-run any time you need to rotate
# the Slack webhook, the encryption key, or any other value below —
# press Enter on any prompt to keep what's already there.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

command -v kubectl >/dev/null 2>&1 || { echo "kubectl not found on PATH" >&2; exit 1; }
command -v openssl >/dev/null 2>&1 || { echo "openssl not found on PATH" >&2; exit 1; }

echo "Applying namespaces (observability, token-ui, agent)…"
kubectl apply -f "$SCRIPT_DIR/../00-namespaces.yaml" >/dev/null

# --- helpers --------------------------------------------------------------

# Reads one key out of an existing Secret (base64-decoded), or "" if the
# Secret/key doesn't exist yet.
current_secret_value() { # namespace secretName key
  kubectl get secret "$2" -n "$1" -o jsonpath="{.data.$3}" 2>/dev/null | base64 -d 2>/dev/null || true
}

# Same, for a ConfigMap (plain text, no decoding needed).
current_configmap_value() { # namespace configMapName key
  kubectl get configmap "$2" -n "$1" -o jsonpath="{.data.$3}" 2>/dev/null || true
}

# Prompts with the current value shown as the default; Enter keeps it.
# prompt LABEL CURRENT [hidden]
prompt() {
  local label="$1" current="$2" hidden="${3:-}" hint="" input
  if [ -n "$current" ]; then
    if [ "$hidden" = "hidden" ]; then
      hint=" [keep current, ending in …${current: -4}]"
    else
      hint=" [keep: $current]"
    fi
  fi
  if [ "$hidden" = "hidden" ]; then
    read -r -s -p "$label$hint: " input
    echo >&2
  else
    read -r -p "$label$hint: " input >&2
  fi
  if [ -z "$input" ]; then echo "$current"; else echo "$input"; fi
}

apply_secret() { # namespace name  -- then literal KEY=VALUE pairs on stdin, one per line
  local ns="$1" name="$2"
  shift 2
  local args=()
  for kv in "$@"; do args+=(--from-literal="$kv"); done
  kubectl create secret generic "$name" -n "$ns" "${args[@]}" --dry-run=client -o yaml | kubectl apply -f - >/dev/null
  echo "  applied secret/$name in namespace $ns"
}

apply_configmap() {
  local ns="$1" name="$2"
  shift 2
  local args=()
  for kv in "$@"; do args+=(--from-literal="$kv"); done
  kubectl create configmap "$name" -n "$ns" "${args[@]}" --dry-run=client -o yaml | kubectl apply -f - >/dev/null
  echo "  applied configmap/$name in namespace $ns"
}

# ---------------------------------------------------------------------------
echo
echo "== token-ui: the web app + Postgres =="

CUR_ENC=$(current_secret_value token-ui token-ui-secrets ENCRYPTION_KEY)
ENCRYPTION_KEY=$(prompt "Encryption key for saved Credentials (blank = generate)" "$CUR_ENC" hidden)
if [ -z "$ENCRYPTION_KEY" ]; then
  ENCRYPTION_KEY=$(openssl rand -base64 32)
  echo "  generated a new encryption key"
fi

CUR_PG=$(current_secret_value token-ui token-ui-secrets POSTGRES_PASSWORD)
POSTGRES_PASSWORD=$(prompt "Postgres password (blank = generate)" "$CUR_PG" hidden)
if [ -z "$POSTGRES_PASSWORD" ]; then
  POSTGRES_PASSWORD=$(openssl rand -hex 16)
  echo "  generated a new Postgres password"
fi
DATABASE_URL="postgresql://agentobs:${POSTGRES_PASSWORD}@db:5432/agentobs"

CUR_SLACK=$(current_secret_value token-ui token-ui-secrets SLACK_WEBHOOK_URL)
SLACK_WEBHOOK_URL=$(prompt "Slack webhook URL for alerts (optional, org-wide default)" "$CUR_SLACK" hidden)

apply_secret token-ui token-ui-secrets \
  "ENCRYPTION_KEY=$ENCRYPTION_KEY" \
  "POSTGRES_PASSWORD=$POSTGRES_PASSWORD" \
  "DATABASE_URL=$DATABASE_URL" \
  "SLACK_WEBHOOK_URL=$SLACK_WEBHOOK_URL"

# ---------------------------------------------------------------------------
echo
echo "== observability: Langfuse + Grafana =="

CUR_LPK=$(current_secret_value observability observability-secrets LANGFUSE_PUBLIC_KEY)
LANGFUSE_PUBLIC_KEY=$(prompt "Langfuse public key (optional — Project Settings > API Keys)" "$CUR_LPK")

CUR_LSK=$(current_secret_value observability observability-secrets LANGFUSE_SECRET_KEY)
LANGFUSE_SECRET_KEY=$(prompt "Langfuse secret key (optional)" "$CUR_LSK" hidden)

CUR_LEP=$(current_secret_value observability observability-secrets LANGFUSE_OTLP_ENDPOINT)
LANGFUSE_OTLP_ENDPOINT=$(prompt "Langfuse OTLP endpoint" "${CUR_LEP:-https://cloud.langfuse.com/api/public/otel}")

CUR_GFP=$(current_secret_value observability observability-secrets GF_SECURITY_ADMIN_PASSWORD)
GF_SECURITY_ADMIN_PASSWORD=$(prompt "Grafana admin password" "${CUR_GFP:-admin}" hidden)

apply_secret observability observability-secrets \
  "LANGFUSE_PUBLIC_KEY=$LANGFUSE_PUBLIC_KEY" \
  "LANGFUSE_SECRET_KEY=$LANGFUSE_SECRET_KEY" \
  "LANGFUSE_OTLP_ENDPOINT=$LANGFUSE_OTLP_ENDPOINT" \
  "GF_SECURITY_ADMIN_PASSWORD=$GF_SECURITY_ADMIN_PASSWORD"

# ---------------------------------------------------------------------------
echo
echo "== agent: the example chatbot =="
echo "   (usually easier to leave blank and configure later from the agent's own"
echo "   Settings panel, once you've issued an access key in token-ui — but you"
echo "   can set it here too)"

CUR_GBU=$(current_configmap_value agent agent-config GATEWAY_BASE_URL)
GATEWAY_BASE_URL=$(prompt "Gateway base URL (optional)" "$CUR_GBU")

CUR_GM=$(current_configmap_value agent agent-config GATEWAY_MODEL)
GATEWAY_MODEL=$(prompt "Model" "${CUR_GM:-gpt-4o-mini}")

CUR_GS=$(current_secret_value agent agent-secrets GATEWAY_SECRET)
GATEWAY_SECRET=$(prompt "Gateway secret (optional)" "$CUR_GS" hidden)

apply_configmap agent agent-config \
  "GATEWAY_BASE_URL=$GATEWAY_BASE_URL" \
  "GATEWAY_MODEL=$GATEWAY_MODEL"
apply_secret agent agent-secrets \
  "GATEWAY_SECRET=$GATEWAY_SECRET"

# ---------------------------------------------------------------------------
echo
read -r -p "Restart the running Deployments now so they pick up these values? [y/N] " RESTART
if [[ "$RESTART" =~ ^[Yy]$ ]]; then
  for pair in "token-ui/web" "token-ui/db" "observability/otel-collector" "observability/grafana" "agent/agent"; do
    ns="${pair%/*}"; name="${pair#*/}"
    if kubectl get deployment "$name" -n "$ns" >/dev/null 2>&1; then
      kubectl rollout restart "deployment/$name" -n "$ns" >/dev/null
      echo "  restarted deployment/$name in namespace $ns"
    fi
  done
else
  echo "Skipped — new Secret/ConfigMap values only take effect on a pod's next restart."
fi

echo
echo "Done."
