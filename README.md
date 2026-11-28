# business-layer

The orchestration microservices of the RAG chatbot: a Nest monorepo with three apps. None of them touches a database; all data goes to the service layer over gRPC.

```
Flutter web ──HTTP/SSE──▶ api-gateway ──gRPC stream──▶ chat-service ──▶ Ollama
                              │ BullMQ (Redis)              │
                              ▼                             │
                        ingestion-worker ──▶ Ollama, Whisper, ffmpeg
                              │ gRPC                        │ gRPC
                              ▼                             ▼
                 knowledge-service, conversation-service (../service-layer)
```

| App | Port | Does |
|---|---|---|
| [`api-gateway`](apps/api-gateway/src) | 3000 (HTTP) | The public API below. Saves uploads to the shared volume and queues them; relays chat and ingestion progress as SSE; serves media and keyframes; aggregates `/health` |
| [`ingestion-worker`](apps/ingestion-worker/src) | none | Consumes the BullMQ `ingest` queue, one job at a time (one GPU): extract, transcribe, caption, chunk, embed, store |
| [`chat-service`](apps/chat-service/src) | 50053 (gRPC) | The RAG loop; `ChatService.Answer` streams retrieval, tokens and the saved message |

Shared libraries:

| Library | Contents |
|---|---|
| [`libs/common`](libs/common/src) | Config, gRPC clients for each service, the Redis event bus, the queue definition, storage paths, token counting |
| [`libs/ai`](libs/ai/src) | Ollama (embeddings, chat, vision captions), Whisper, ffmpeg |
| [`libs/ingestion`](libs/ingestion/src) | Text extraction, chunkers, video scene planning |
| [`libs/chat`](libs/chat/src) | Prompt building with a token budget; the view models sent to the browser |
| [`common-proto`](../common-proto) (submodule) | The gRPC contracts and their generated types, imported as `@app/contracts/<name>` |

## Endpoints (api-gateway)

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | Every service: knowledge, conversation, chat (with Ollama), ingestion workers and queue, Whisper |
| POST | `/documents` | Upload to the shared library (multipart `file`) |
| GET | `/documents` | List library documents |
| GET | `/documents/:id` | One document with its pipeline status |
| PATCH | `/documents/:id` | `{ "note": "…" }`: what the user knows about the file (artist, speaker, a correction), max 500 characters |
| PATCH | `/chunks/:id` | `{ "content": "…" }`: correct a chunk's text; it is re-embedded and marked edited |
| POST | `/chunks/:id/replace` | `{ "before": "…", "after": "…" }`: apply a correction confirmed in chat to the chunk's current text (every occurrence); 409 if `before` is no longer there |
| GET | `/documents/:id/chunks` | Chunk inspector: text, token count, timestamps, first embedding values |
| GET | `/documents/:id/events` | SSE: pipeline stage changes until `ready` or `failed` |
| DELETE | `/documents/:id` | Delete a document; its files are removed through `document.deleted` |
| GET | `/media/:id` | Original file, Range-enabled for audio/video seeking |
| GET | `/frames/:chunkId` | Keyframe image of a video chunk |
| POST/GET | `/conversations` | Create / list conversations |
| GET/DELETE | `/conversations/:id` | Get / delete (messages go with it; attachments through `conversation.deleted`) |
| GET | `/conversations/:id/messages` | History with citations and token usage |
| POST | `/conversations/:id/messages` | `{ "content": "…", "attachmentIds": [...] }`: send a message (with the chat files sent along); the answer streams back as SSE |
| GET/POST | `/conversations/:id/attachments` | Files searchable only inside this conversation |

### Chat stream

`POST /conversations/:id/messages` with `{"content": "..."}` returns `text/event-stream`:

1. `correction` (only when the message corrects a transcript or states a fact about a file): proposed edits `{chunkId, filename, startMs, endMs, before, after, context, occurrences}` and an optional note. Nothing is saved until the user confirms (`POST /chunks/:id/replace`, `PATCH /documents/:id`)
2. `retrieval`: the search query used, every hit with cosine similarity, vector/full-text rank and RRF score, and whether it went into the prompt (`used`, `below-threshold`, `over-budget`)
3. `token`: answer text deltas
4. `done`: the saved message with citations, plus Ollama's real `promptTokens` / `completionTokens` and our estimate
5. `error`: if anything fails mid-stream

Each event is one message of the `ChatService.Answer` gRPC stream ([`chat.proto`](common-proto/proto/chat.proto)). Closing the HTTP request cancels the gRPC call, and chat-service aborts generation.

## Messaging

| Name | Kind | Direction |
|---|---|---|
| `ingest` | BullMQ queue (key prefix `rag`) | api-gateway → ingestion-worker; durable, survives worker restarts |
| `document.progress` | Redis event | ingestion-worker → api-gateway (SSE) |
| `document.deleted` | Redis event | knowledge-service → api-gateway (remove files), ingestion-worker (cancel) |

## How it works

**Ingestion** ([ingestion.pipeline.ts](apps/ingestion-worker/src/ingestion.pipeline.ts)):

- Text (`.txt`, `.md`, `.pdf`): extract, then [recursive token-aware chunking](libs/ingestion/src/chunker.ts) to about 400 tokens with 60 tokens of overlap, embed, store.
- Audio: ffmpeg to 16 kHz mono, Whisper with segment timestamps, then [segments packed into windows](libs/ingestion/src/segment-chunker.ts) of at most 400 tokens and 30 seconds.
- Video: [scene-change keyframes](libs/ingestion/src/video-scenes.ts) (adaptive threshold, at least one per 30 s, at most 40), Whisper on the audio track, a vision caption per keyframe including on-screen text, then one `Speech: … / Delivery: … / Tone: … / On screen: …` chunk per scene with its time range and keyframe.
- Audio and video chunks get up to two extra lines, only when something stands out (status `analyzing` while tone runs):
  - `Delivery:` from [delivery.ts](libs/ingestion/src/delivery.ts): speaking rate and pauses from Whisper's word timestamps, loudness from ffmpeg (one RMS value per second), each compared with the recording's own median. Thresholds are constants at the top of the file.
  - `Tone:` from `OllamaService.tone()`: sentiment and one emotion from the transcript text, using Ollama structured output. One short call per chunk with at least 8 words.
  - Switch either off with `DELIVERY_ENABLED=false` / `SENTIMENT_ENABLED=false`. `WHISPER_PROMPT` lists names and jargon to spell right (sent as `prompt` and `hotwords`).
  - Guards for generic files (constants in `delivery.ts`): no Delivery line when talk is under half of a chunk's audible time (`MIN_SPEECH_COVERAGE`, `SPEECH_GAP_MS`); gaps that span a video scene cut are not pauses (`CUT_TOLERANCE_MS`); files under 60 words per minute get none (`MIN_WORDS_PER_MINUTE`). See `../infra/README.md` for what they cannot catch (several speakers, songs).
- Before any of this, [hallucination.ts](libs/ingestion/src/hallucination.ts) drops segments Whisper invented over noise or music (looping text, a sentence repeated segment after segment, segments timed after the end) together with their own words, for every audio and video file. `WHISPER_FILTER_HALLUCINATIONS=false` turns it off.

**Chat** ([chat.service.ts](apps/chat-service/src/chat.service.ts)):

1. Condense follow-ups into a standalone query.
2. Embed it with a query instruction (qwen3-embedding is instruction-aware; documents are embedded without one).
3. Hybrid search in knowledge-service: library plus this conversation's attachments.
4. Drop hits under `RAG_MIN_SIMILARITY`; if none remain, the model answers without context.
5. [Build the prompt within a token budget](libs/chat/src/prompt-builder.ts): `num_ctx` minus room for the answer, with a share reserved for history. Keyframes of the best video hits are attached as images.
6. Stream from Ollama and persist the answer in conversation-service with citations and real token counts.

**Tokens**: `gpt-tokenizer` gives approximate counts for chunk sizing and budgeting (Ollama has no tokenize endpoint). The real counts come from Ollama's `prompt_eval_count` and `eval_count`.

## Run locally

The service layer, Redis, Ollama and Whisper must be running (see `../infra`). ffmpeg is only in the ingestion-worker Docker image, so run audio and video through compose.

```
git -c protocol.file.allow=always submodule update --init   # the contracts; the flag is needed while the URL is a local path
cp .env.example .env
npm install
npm run build
npm run start:chat-service        # each in its own shell
npm run start:ingestion-worker
npm run start:api-gateway
npm test                          # chunkers, scene planning, prompt budget
node scripts/e2e.mjs <library-file> <attachment-file>
node scripts/ask.mjs "question" ...
```

Docker: one image per app, `docker build --build-arg APP=api-gateway .`

All three contracts (`knowledge.proto`, `conversation.proto` and the internal `chat.proto`) live in [`common-proto`](../common-proto), a git submodule at `common-proto/`; this repo runs no protoc. To change one, edit and tag it in `common-proto` (see its README), then bump the submodule here: `cd common-proto && git fetch && git checkout <tag>`, and commit the new pointer.
