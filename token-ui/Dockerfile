# Single-stage image: simpler and more robust for a POC than a
# standalone/traced build, at the cost of a larger image.
FROM node:20-alpine
RUN apk add --no-cache openssl libc6-compat
WORKDIR /app

COPY package.json package-lock.json* ./
COPY prisma ./prisma
RUN npm install

COPY . .
RUN npx prisma generate
RUN npm run build

COPY docker-entrypoint.sh ./docker-entrypoint.sh
RUN chmod +x ./docker-entrypoint.sh

EXPOSE 3000
ENV PORT=3000 NODE_ENV=production

ENTRYPOINT ["./docker-entrypoint.sh"]
CMD ["npm", "run", "start"]
