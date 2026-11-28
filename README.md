# business-layer

NestJS HTTP API of the RAG chatbot. It owns orchestration: uploads, ingestion pipelines, model calls (Ollama, Whisper), prompt assembly and streaming. It never touches the database directly; all data goes through the Service Layer over gRPC.

```
Flutter web ──HTTP/SSE──> business-layer ──gRPC──> service-layer ──SQL──> Postgres + pgvector
                             ├── Ollama   (embeddings, chat, vision)
                             └── Whisper  (speech-to-text)
```

## Endpoints

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | Postgres (via gRPC), Ollama and Whisper reachability, active models and RAG settings |
| POST | `/documents` | Upload to the shared library (multipart `file`) |
| GET | `/documents` | List library documents |
| GET | `/documents/:id` | One document with its pipeline status |
| GET | `/documents/:id/chunks` | Chunk inspector: text, token count, timestamps, first embedding values |
| GET | `/documents/:id/events` | SSE: pipeline stage changes until `ready` or `failed` |
| DELETE | `/documents/:id` | Delete a document, its chunks and files |
| GET | `/media/:id` | Original file, Range-enabled for audio/video seeking |
| GET | `/frames/:chunkId` | Keyframe image of a video chunk |
| POST/GET | `/conversations` | Create / list conversations |
| GET/DELETE | `/conversations/:id` | Get / delete (cascades to messages and attachments) |
| GET | `/conversations/:id/messages` | History with citations and token usage |
| POST | `/conversations/:id/messages` | Send a message; the answer streams back as SSE |
| GET/POST | `/conversations/:id/attachments` | Files searchable only inside this conversation |

### Chat stream

`POST /conversations/:id/messages` with `{"content": "..."}` returns `text/event-stream`:

1. `retrieval`: the search query used, every hit with cosine similarity, vector/full-text rank and RRF score, and whether it went into the prompt (`used`, `below-threshold`, `over-budget`)
2. `token`: answer text deltas
3. `done`: the saved message with citations, plus Ollama's real `promptTokens` / `completionTokens` and our estimate
4. `error`: if anything fails mid-stream

## How it works

**Ingestion** ([ingestion.service.ts](src/ingestion/ingestion.service.ts)): one job at a time (the GPU is shared), status persisted at every stage so the UI and a restarted process both know where a job stands.

- Text (`.txt`, `.md`, `.pdf`): extract, then [recursive token-aware chunking](src/ingestion/chunker.ts) to about 400 tokens with 60 tokens of overlap, embed, store.
- Audio: ffmpeg to 16 kHz mono, Whisper with segment timestamps, then [segments packed into windows](src/ingestion/segment-chunker.ts) of at most 400 tokens and 30 seconds.
- Video: [scene-change keyframes](src/ingestion/video-scenes.ts) (adaptive threshold, one per 30 s at least, 40 at most), Whisper on the audio track, a vision caption per keyframe including on-screen text, then one `Speech: … / On screen: …` chunk per scene with its time range and keyframe. The keyframes of the best video hits are sent to the vision model when answering.

ffmpeg ships in the Docker image; run audio and video ingestion through `../infra` compose.

**Chat** ([chat.service.ts](src/chat/chat.service.ts)):

1. Condense follow-ups into a standalone query.
2. Embed it with a query instruction (qwen3-embedding is instruction-aware; documents are embedded without one).
3. Hybrid search in the Service Layer: library plus this conversation's attachments.
4. Drop hits under `RAG_MIN_SIMILARITY`; if none remain, the model answers without context.
5. [Build the prompt within a token budget](src/chat/prompt-builder.ts): `num_ctx` minus room for the answer, with a share reserved for history.
6. Stream from Ollama and persist the answer with citations and real token counts.

**Tokens**: `gpt-tokenizer` gives approximate counts for chunk sizing and budgeting (Ollama has no tokenize endpoint). The real counts come from Ollama's `prompt_eval_count` and `eval_count`.

## Run

```
cp .env.example .env      # Service Layer, Ollama and Whisper must be reachable
npm install
npm run build && node dist/main.js
npm test                  # chunker and prompt-budget unit tests
node scripts/e2e.mjs <library-file> <attachment-file>
```

The gRPC contract lives in `../service-layer/proto`. After changing it, run `npm run proto:sync` here.
