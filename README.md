# Archive Core: business layer (archivecore-bl-api)

Part of **Archive Core**, a six-repo project (archivecore-bl-api, archivecore-sl-service, archivecore-web, archivecore-infra, archivecore-db-schema, archivecore-common-proto) cloned side by side in one folder; see [Get the code](https://github.com/megafasd/archivecore-infra#2-get-the-code).

The orchestration layer of Archive Core: one NestJS app. It never touches a database; all data goes to the service layer over gRPC. The structure and naming follow a reference business-layer layout (`reference-bl-api`).

```
Flutter web ──HTTP/SSE──▶ business-layer ──gRPC──▶ service-layer ──▶ Postgres (pgvector)
                           │  chat module ──────────▶ Ollama
                           │  ingestion module ─────▶ Ollama, Whisper, ffmpeg
                           └─ BullMQ queue + events ─▶ Redis
```

What used to be three apps (`api-gateway`, `chat-service`, `ingestion-worker`) is now three modules of this app:
- **HTTP:** the REST controllers.
- **chat:** runs in-process, with no gRPC server. The BL serves REST only.
- **ingestion:** a BullMQ processor in the same process.

## Layout

```
src/app/
  main.ts, tracing.ts, app.module.ts
  common/                 # bootstrap (globals, swagger, microservices), configs, constants, filters, services, utils
  common-proto/           # git submodule: proto/ + generated messages/
  modules/
    health/               # GET /health: every dependency
    document/             # uploads, list/get/note/delete, SSE progress, /media
    chunk/                # chunk corrections, /frames
    conversation/         # conversations, history, attachments
    chat/                 # the RAG loop + POST /conversations/:id/messages (SSE)
    ingestion/            # BullMQ processor: extract, transcribe, caption, chunk, embed, store
    ai/                   # Ollama and Whisper clients, ffmpeg helpers
test/                     # HTTP e2e (jest-e2e.json)
```

Every feature module has the same shape:

```
<feature>/
  <feature>.module.ts               # { provide: I<Entity>Service, useClass: <Entity>Service }, its gRPC client
  domain/
    controllers/<entity>.controller.ts   # @Controller({ path: '<kebab>', version: '1' }), Swagger-documented, injects I<Entity>Service
    services/<entity>.service.ts         # extends I<Entity>Service; gRPC calls via grpcCall() -> handleGrpcError
    interfaces/<entity>-service.interface.ts   # abstract class used as the DI token
    dto/<verb>-<entity>.dto.ts           # HTTP-only, class-validator + @nestjs/swagger
    utils/<name>.util.ts(+.spec.ts)
```

### Conventions

- **gRPC clients** are registered per feature module with `ClientsModule.registerAsync`. Their tokens are `KNOWLEDGE_GRPC_SERVICE` and `CONVERSATION_GRPC_SERVICE`, and their URLs come from `KNOWLEDGE_SERVICE_URL` and `CONVERSATION_SERVICE_URL`.
- **Errors:** service-layer errors become HTTP errors in `handleGrpcError`: NOT_FOUND → 404, INVALID_ARGUMENT → 400, ALREADY_EXISTS → 409, UNAVAILABLE → 503.
- **Paging:** list RPCs are paged (`limit` ≤ 100). The services read every page (`collectAllPages`), so the REST lists stay complete.
- **Imports** are absolute from the repo root (`src/app/...`) across modules, and relative inside a module.

## Endpoints

All routes are under `/{API_PREFIX}/v1` (default `/rag/v1`). Swagger UI is at `/{API_PREFIX}/api`, and the spec at `/{API_PREFIX}/api-json`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | Every dependency: service layer (both domains), Ollama, ingestion worker and queue, Whisper |
| POST | `/documents` | Upload to the shared library (multipart `file`) |
| GET | `/documents?scope=library` | List documents |
| GET | `/documents/:id` | One document with its pipeline status |
| PATCH | `/documents/:id` | `{ "note": "…" }`: what the user knows about the file, max 500 characters |
| GET | `/documents/:id/chunks` | Chunk inspector: text, token count, timestamps, first embedding values |
| GET | `/documents/:id/events` | SSE: pipeline stage changes until `ready` or `failed` |
| DELETE | `/documents/:id` | Delete a document; its files go through `document.deleted` |
| PATCH | `/chunks/:id` | `{ "content": "…" }`: correct a chunk's text; it is re-embedded and marked edited |
| POST | `/chunks/:id/replace` | `{ "before": "…", "after": "…", "starts": [n] }`: apply a correction to this chat's attachment at exactly those offsets (without `starts`, `before` must occur once); returns the new `starts` for undo; 409 if the text is gone, ambiguous, or changed meanwhile |
| GET/POST | `/conversations/:id/overrides` | `{ "chunkId": "…", "before": "…", "after": "…" }`: a correction to a library chunk, read into it in this conversation only |
| DELETE | `/conversations/:id/overrides/:overrideId` | Remove an override (Undo) |
| POST | `/documents/:id/reindex` | Run ingestion again (picks up page numbers, OCR, file names in embeddings); 409 while processing |
| GET | `/media/:id` | Original file, Range-enabled for audio/video seeking |
| GET | `/frames/:chunkId` | Picture of a chunk: a video keyframe or an image item |
| POST/GET | `/conversations` | Create / list conversations |
| GET/DELETE | `/conversations/:id` | Get / delete (messages go with it; attachments through `conversation.deleted`) |
| GET | `/conversations/:id/messages` | History with citations and token usage |
| POST | `/conversations/:id/messages` | `{ "content": "…", "attachmentIds": [...] }`: send a message; the answer streams back as SSE |
| GET/POST | `/conversations/:id/attachments` | Files searchable only inside this conversation |

Validation errors are 400 responses with a single `message` string.

### Chat stream

`POST /conversations/:id/messages` returns `text/event-stream` with these events:

1. **`correction`:** sent only when the message corrects a transcript or states a fact about a file. It carries proposed edits and an optional note. Nothing is saved until the user confirms (`POST /chunks/:id/replace`, `PATCH /documents/:id`).
2. **`retrieval`:** the search query used, and every hit with its cosine similarity, vector/full-text rank, RRF score, and whether it went into the prompt (`used`, `below-threshold`, `over-budget`).
3. **`token`:** answer text deltas.
4. **`done`:** the saved message with its citations, plus Ollama's real `promptTokens` / `completionTokens` and our estimate.
5. **`error`:** sent if anything fails mid-stream.

Closing the HTTP request aborts generation.

## Messaging

| Name | Kind | Direction |
|---|---|---|
| `ingest` | BullMQ queue (key prefix `rag`) | document module → ingestion module; durable across restarts |
| `document.progress` | Redis event | ingestion module → document module (SSE) |
| `document.deleted` | Redis event | service layer → document module (remove files), ingestion module (cancel) |

## How it works

**Ingestion** ([ingestion-pipeline.service.ts](src/app/modules/ingestion/domain/services/ingestion-pipeline.service.ts)):

- **Text** (`.txt`, `.md`, `.pdf`): extract the text, apply [recursive token-aware chunking](src/app/modules/ingestion/domain/utils/chunker.util.ts) to about 400 tokens with 60 tokens of overlap, then embed and store. A PDF is [chunked page by page](src/app/modules/ingestion/domain/utils/extract-text.util.ts), so citations name the page; a page with no text layer (a scan) is rendered and read by the vision model first (OCR, up to `OCR_MAX_PAGES` per document).
- **Images** (`.png`, `.jpg`, `.jpeg`, `.webp`): normalised to a JPEG, described by the vision model with its text transcribed (`On screen: …`), and kept as the chunk's picture, so answers can show it and the model sees it again.
- **Embeddings** carry the file name (`File: <name>` before the content, [embedding-input.util.ts](src/app/common/utils/embedding-input.util.ts)), so a chunk is found when a question names its item. Only the embedding sees it; the stored text is unchanged. `POST /documents/:id/reindex` runs ingestion again for items stored before a pipeline change.
- **Known limit:** pictures are searched through their descriptions, not by an image embedding, so a detail the description misses cannot be found by search (the model still sees the picture once its excerpt is retrieved).
- **Audio:** ffmpeg converts it to 16 kHz mono and Whisper transcribes it with segment timestamps. The [segments are packed into windows](src/app/modules/ingestion/domain/utils/segment-chunker.util.ts) of at most 400 tokens and 30 seconds.
- **Video:**
  - [scene-change keyframes](src/app/modules/ingestion/domain/utils/video-scenes.util.ts)
  - Whisper on the audio track
  - a vision caption per keyframe
  - then one `Speech / Delivery / Tone / On screen` chunk per scene
- **Extra lines on audio and video chunks:** a `Delivery:` line ([delivery.util.ts](src/app/modules/ingestion/domain/utils/delivery.util.ts)) and a `Tone:` line (`OllamaService.tone()`), added only when something stands out.
- **Whisper hallucinations:** [hallucination.util.ts](src/app/modules/ingestion/domain/utils/hallucination.util.ts) drops segments Whisper invented over noise or music.

**Chat** ([chat.service.ts](src/app/modules/chat/domain/services/chat.service.ts)) runs these steps:
1. Condense follow-ups into a standalone query.
2. Embed it, and the message as typed when it differs (re-querying).
3. Run hybrid search in the service layer for each, and fuse the results. The keyword half also searches the stored wording of any correction the question uses.
4. [Decide what is relevant](src/app/modules/chat/domain/utils/relevance.util.ts): with the reranker, by its score (`RERANK_MIN_SCORE`); without it, by `RAG_MIN_SIMILARITY` or a top-`RAG_KEYWORD_KEEP` full-text rank.
5. Read this chat's [overrides](src/app/modules/chat/domain/utils/override.util.ts) into the excerpts.
6. [Build the prompt within a token budget](src/app/modules/chat/domain/utils/prompt-builder.util.ts), choosing pictures only for excerpts that are used, then attach them.
7. Save the question, stream from Ollama, and save the answer with its citations (a partial answer is saved too when the browser leaves).

## Run locally

The service layer, Redis, Ollama and Whisper must be running (see `../archivecore-infra`). Audio and video ingestion needs `ffmpeg` on the PATH; the Docker image includes it.

```
git submodule update --init      # the contracts; not needed if you cloned with --recurse-submodules
cp .env.example .env
npm install
npm run build
npm run start:prod              # or: npm run start:dev
npm test                        # unit tests
npm run test:e2e                # HTTP contract (no external services needed)
node scripts/e2e.mjs <library-file> <attachment-file>   # against a running stack
node scripts/ask.mjs "question" ...
```

To build the Docker image: `docker build .`

The contracts live in [`common-proto`](https://github.com/megafasd/archivecore-common-proto), a git submodule at `src/app/common-proto/`; this repo runs no protoc. To change one, edit and tag it in `common-proto` (see its README). Then bump the submodule here: `cd src/app/common-proto && git fetch && git checkout <tag>`, and commit the new pointer.
