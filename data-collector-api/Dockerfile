# syntax=docker/dockerfile:1.7
# ---------------------------------------------------------------------------
# data-collector-api -- standalone ingest service
# Build:  docker build -t data-collector-api:latest data-collector-api
# Run:    docker run --rm -p 8787:8787 --env-file data-collector-api/.env data-collector-api:latest
# ---------------------------------------------------------------------------
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:22-alpine AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    LOG_LEVEL=info
WORKDIR /app

# Run as the unprivileged node user provided by the base image.
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY scripts ./scripts
COPY .env.example ./

USER node
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/server.js"]
