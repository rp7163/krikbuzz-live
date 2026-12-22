# Krikbuzz Live — single-service image (API + WebSocket hub + built client).
FROM node:20-bookworm-slim AS build

WORKDIR /app
COPY package*.json ./
COPY client/package*.json ./client/
RUN npm install --omit=dev --no-audit --no-fund || npm install --no-audit --no-fund

COPY client ./client
RUN cd client && npm install --no-audit --no-fund && npm run build

FROM node:20-bookworm-slim AS runtime

ENV NODE_ENV=production
WORKDIR /app
# better-sqlite3 needs python/make only if no prebuilt binary is available
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY server ./server
COPY --from=build /app/client/dist ./client/dist

ENV DB_PATH=/data/krikbuzz.sqlite
RUN mkdir -p /data
VOLUME ["/data"]

EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=4s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>r.ok?process.exit(0):process.exit(1)).catch(()=>process.exit(1))"

CMD ["node", "server/src/index.js"]
