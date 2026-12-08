# Runs the web chat UI (server.js) by default. The terminal CLI
# (index.js) still works from this same image — override the command:
#   docker compose run --rm agent npm run cli
FROM node:22-alpine
WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install --omit=dev

COPY index.js server.js providers.js ./
COPY public ./public

EXPOSE 3300
ENV PORT=3300

CMD ["node", "server.js"]
