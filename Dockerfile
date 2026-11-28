# One image per business service:
#   docker build --build-arg APP=api-gateway|ingestion-worker|chat-service .
ARG APP=api-gateway

# --- build ---
FROM node:24-bookworm-slim AS build
ARG APP
WORKDIR /app
COPY package*.json ./
# gRPC types come generated from the common-proto submodule, so no install scripts are needed.
RUN npm ci --ignore-scripts
COPY . .
RUN npx nest build ${APP}

# --- runtime ---
FROM node:24-bookworm-slim
ARG APP
ENV APP=${APP} NODE_ENV=production STORAGE_DIR=/data
# ffmpeg/ffprobe only where media is processed.
RUN if [ "$APP" = "ingestion-worker" ]; then \
      apt-get update && apt-get install -y --no-install-recommends ffmpeg \
      && rm -rf /var/lib/apt/lists/*; \
    fi
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --from=build /app/dist/apps/${APP} ./dist
COPY common-proto/proto ./common-proto/proto
RUN mkdir -p /data && chown node:node /data
VOLUME /data
USER node
# exec: node becomes PID 1 and receives SIGTERM, so shutdown hooks run (the worker releases its job).
CMD ["sh", "-c", "exec node dist/apps/$APP/src/main.js"]
