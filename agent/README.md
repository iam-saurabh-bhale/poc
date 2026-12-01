# Example agent: a gateway-backed chatbot

Proves the pitch from [ARCHITECTURE.md](../ARCHITECTURE.md): point a stock provider
SDK at an issued URL + secret, no other code change, and every call still gets captured by the
gateway (dashboard, Grafana, Langfuse).

Two ways to use it — a browser chat UI (`server.js`) and a terminal chatbot (`index.js`). Both
are the same stock `openai` SDK client, just with a different front end.

## Setup

1. In poc-web, save an OpenAI Credential (`/credentials`) with a real OpenAI API key.
2. Issue an Access Key for it (`/access-keys`) — copy the Base URL and Secret from the one-time
   reveal box.
3. Paste them in — either way works:
   - **From the page**: open the web UI, click **Settings**, paste the Base URL and Secret, Save.
     No restart needed, and it's saved to `agent/data/config.json` so it survives one.
   - **Via `.env`**: `cp .env.example .env` here and paste the two values in (only read if no
     settings have been saved from the page yet — a page-saved value always wins after that).

## Run it

**Via Docker** (recommended — it's already in `docker-compose.yml` as the `agent` service):
```bash
docker compose up -d --build agent
```
Then open **http://localhost:3300**. It starts with the rest of the stack even before `.env` is
filled in — it just can't send chats yet, and says so in the page header.

Set `GATEWAY_BASE_URL`'s host to `web` (poc-web's compose service name), not `localhost` —
containers on the same network reach each other by service name, not the host-published port:
```
GATEWAY_BASE_URL="http://web:3000/api/gateway/<access-key-id>/v1"
```

**Locally** (outside Docker — use `localhost` instead of `web` in `GATEWAY_BASE_URL`):
```bash
npm install
npm start        # web UI at http://localhost:3300
npm run cli      # or the terminal chatbot instead
```

```
you> what's 2+2?
agent> 4
```

The Settings panel and `data/config.json` only apply to the web UI — the terminal chatbot
(`npm run cli`) always reads straight from `.env`.

Neither process ever holds the real OpenAI token — only `GATEWAY_BASE_URL` and `GATEWAY_SECRET`.
Every message you send shows up in poc-web's dashboard and Grafana within seconds, attributed to
this access key's owner.
