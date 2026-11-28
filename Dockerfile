# --- build ---
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
# Generated gRPC types are committed, so no install scripts (protoc download) are needed.
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build

# --- runtime ---
FROM node:24-bookworm-slim
# ffmpeg/ffprobe: audio normalisation, video demuxing and keyframe extraction.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production STORAGE_DIR=/data
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY proto ./proto
RUN mkdir -p /data && chown node:node /data
VOLUME /data
EXPOSE 3000
USER node
CMD ["node", "dist/main.js"]
