# --- build ---
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
# gRPC types come generated from the common-proto submodule, so no install scripts are needed.
RUN npm ci --ignore-scripts
COPY . .
RUN npx nest build

# --- runtime ---
FROM node:24-bookworm-slim
ENV NODE_ENV=production STORAGE_DIR=/data
# ffmpeg/ffprobe: the ingestion module extracts audio, keyframes and loudness.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
# dist holds the app and the .proto assets (dist/app/common-proto/proto).
COPY --from=build /app/dist ./dist
RUN mkdir -p /data && chown node:node /data
VOLUME /data
USER node
# exec: node becomes PID 1 and receives SIGTERM, so shutdown hooks run (the ingestion worker releases its job).
CMD ["sh", "-c", "exec node dist/app/main.js"]
