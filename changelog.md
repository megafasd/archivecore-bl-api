# Changelog

All notable changes to this project are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [1.0.0] - 2026-11-29

### Summary
The structure and naming now follow a reference business-layer layout. `api-gateway`, `chat-service` and `ingestion-worker` are merged into one app.

### Added
- **Routing:** URI versioning; all routes are now under `/{API_PREFIX}/v1` (default `/rag/v1`).
- **Docs:** Swagger UI at `/{API_PREFIX}/api`.
- **Validation:** HTTP DTOs with class-validator, applied by a global `ValidationPipe`. Errors stay a single `message` string.
- **DI tokens:** abstract classes `I<Entity>Service` with `{ provide, useClass }` bindings.
- **Errors:** `handleGrpcError`, which maps service-layer gRPC errors to HTTP statuses.
- **Tests:** unit tests for the new services and the chat SSE controller, and an HTTP e2e test in `test/`.

### Changed
- **Layout:** `src/app/main.ts`, `src/app/common/`, `src/app/modules/<feature>/domain/{controllers,services,interfaces,dto,utils}/`.
- **Chat:** runs in-process (chat module); the BL no longer serves gRPC.
- **Ingestion:** the BullMQ processor runs in the same process (ingestion module).
- **Submodule:** `common-proto` moved to `src/app/common-proto`, and the contracts are on v2.0.0.
- **Imports:** `src/...` instead of `@app/*`. `start:prod` runs `node dist/app/main`, and there is one Docker image.

### Fixed
N/A

### Deprecated
N/A

### Removed
- **Monorepo layout:** `apps/`, `libs/`, and the `@app/*` aliases.
- **`chat.proto`:** with chat in-process there is nothing to serve, so `CHAT_SERVICE_URL` and `CHAT_GRPC_PORT` are gone too.
- **Unversioned routes** (`/documents`, …). Clients must use `/{API_PREFIX}/v1/...`.

### Security
N/A
