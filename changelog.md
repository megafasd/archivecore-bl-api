# Changelog

All notable changes to this project are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [1.3.8] - 2026-11-30

### Summary
A file counts as mentioning a name only when the reranker finds the passage relevant: no more "your files mention it" for a name a file holds in passing.

### Added
N/A

### Changed
N/A

### Fixed
- **False mention notes:** asked about cheese "in the Philippines", the chat was told the user's card statement mentions the Philippines (its billing address) and answered "you couldn't find specific data on this in your provided files… ask me about Velora Oct SOA.pdf". `mentionedFiles` now counts a chunk only when its reranker score is at least `MENTION_MIN_RERANK` (6e-4), and nothing without scores (reranker off or down). Measured: private names 0.0010–1.0 (kept), names in passing 0.000015–0.00038 (dropped); a cosine floor was tried and does not separate them. The change only removes notes: otherwise the existing "nothing relevant" note is used, as before.

### Deprecated
N/A

### Removed
N/A

### Security
N/A

## [1.3.7] - 2026-11-29

### Summary
Follow-up suggestions for conversations that do not use the user's files.

### Added
- **`CONVERSATION_SUGGESTIONS_PROMPT`:** follow-ups from the conversation itself, for an answer that used no excerpts (the general route, or an answer from general knowledge). Before, such answers got no suggestions, and the chips stayed on the generic starters chat after chat.

### Changed
- **Follow-up suggestions** are made on every route but inventory: from the cited or used excerpts as before, and from the conversation when there are none. In that mode a suggestion about the user's files, documents, uploads or data is dropped (`aboutFiles`), and a chat that is only small talk gets none, so the starters stay (after "hello" the model had offered "How can I help you with your documents?").

### Fixed
N/A

### Deprecated
N/A

### Removed
N/A

### Security
N/A

## [1.3.6] - 2026-11-29

### Summary
A question about a photo sent with the message is answered from that photo, and answers speak of the user's files in plain words, without internal labels.

### Added
N/A

### Changed
- **The router is offered the files sent with the message** (marked "sent with the latest message", ahead of earlier ones; `routerFiles`). Before, only earlier files were offered, so for "which song fits this picture" it picked an earlier photo as "this picture".
- **When a message points at files** (sent with it or named in it), this chat's other attachments are left out of the search, and only the pointed-at files' pictures go to the model. A generic "what is in this picture?" also matched keyframes of an unrelated video (reranker ~0.9).
- **Prompt wording:** the model reads of "the user's files", not "excerpts"; the picture label is "— picture attached (n)" instead of a bracketed tag; the system prompt asks it to speak of items as the user knows them ("your photo DSCF0973.JPG", "the song Paper Lantern", "I couldn't find it in your files") and names the words never to use. The no-excerpt mention note is reworded the same way. In a harness against qwen3.5:4b, answers were free of internal words 43/45 times against 27/45, with the same behaviour.

### Fixed
- **Internal labels in answers:** copied picture labels ("([image 1 attached])") and bracketed groups of invalid citation numbers are removed before an answer is saved (`cleanAnswer`).

### Deprecated
N/A

### Removed
N/A

### Security
N/A

## [1.3.5] - 2026-11-29

### Summary
Camera photos ingest, and a file that could not be processed is never passed over in silence.

### Added
N/A

### Changed
- **A message sent with a file that could not be processed** tells the model so ("The user sent DSCF0521.JPG with this message, but it could not be read …"). Before, the file left no trace in the prompt, and a photo that had failed was answered with "you haven't shared an image yet".
- **An image that cannot be converted** fails with "The image could not be read; the file may be damaged or not an image"; ffmpeg's own message goes to the log.

### Fixed
- **Photos failed to ingest** (ENOENT on `frames/<id>/0.jpg`). A still was prepared with the video keyframe command, which seeks first (`-ss 0`); on a single camera JPEG (6240x4160, yuvj422p) that skipped the only frame, and ffmpeg exited 0 having written nothing. Stills are now taken without a seek, and `extractFrame` fails plainly when ffmpeg writes no image.

### Deprecated
N/A

### Removed
N/A

### Security
N/A

## [1.3.4] - 2026-11-29

### Summary
Comparing two library items works: an item is named by a part of its file name, and each named item gets its own chunks. With the reranker on, a chunk holding a code the question names is no longer dropped. The no-excerpt note no longer lets the model deny what a file contains.

### Added
N/A

### Changed
- **Named items** (`namedItems`): a part of a file name joined by a spaced dash names the item on its own, so "Quiet Harbor" names `Quiet Harbor - The Tidewells.mp3`. Bracketed parts and generic one-word parts ("Live", "Remix", "Demo") are ignored. Before, only the whole name matched, and a song asked about by its title went through the relevance gate like any library chunk.
- **In-scope items** each get their own search (`FOCUS_TOP_K` chunks each, whole small items as before), merged round-robin (`interleave`). Before, items over `FOCUS_WHOLE_MAX_CHUNKS` shared one search of `FOCUS_TOP_K`, so in "compare Paper Lantern and Quiet Harbor" the better-matching song took every slot and the other was "not in the material".
- **The no-excerpt mention note** speaks of the passages the search returned, never of a file's contents, and suggests asking about the file directly. "Say the files do not cover it" had the model claim a song file had no lyrics.

### Fixed
- **Reranker and exact codes:** with reranker scores, a top `RAG_KEYWORD_KEEP` full-text match holding a term of the question with a digit (GEN-50917, INV-55120) is kept whatever its score, ahead of the reranked chunks (`keptBy: keyword`). A code in one sentence of a chunk about other things scored 0.047 (0.999 for the sentence alone), and "What is GEN-50917?" was answered "I don't know". Names and acronyms are not covered, so stray excerpts stay out.

### Deprecated
N/A

### Removed
N/A

### Security
N/A

## [1.3.3] - 2026-11-29

### Summary
Empty files are refused at upload.

### Added
N/A

### Changed
- **`POST /documents` and `POST /conversations/:id/attachments`** answer `400` ("<name> is empty.") for a 0-byte file, before anything is registered or queued. Before, the upload was accepted, failed in ingestion with "No content could be extracted", and stayed in the library as a failed item. Both endpoints now document `400` and `415`.

### Fixed
N/A

### Deprecated
N/A

### Removed
N/A

### Security
N/A

## [1.3.2] - 2026-11-29

### Summary
When nothing passes the relevance gate but the user's files mention the question's names or codes, the model is told so instead of "nothing is relevant".

### Added
- **`mentions` on the `retrieval` event:** the files (with the terms) that mention a distinctive term of the question although none of their chunks passed the gate (`mentionedFiles` in `relevance.util.ts`, at most 3). Filled only on the content route when no excerpt went in; otherwise empty.

### Changed
- **The no-excerpt note:** with mentions, the prompt says which files mention which names, that they do not answer the question, that general knowledge is for widely known facts only, and that a name from the files may be private. Without mentions it still says nothing shared is relevant. "What is the Glimmerfax dental insurance provider?" (the handbook names Glimmerfax but not dental insurance) was answered by inventing or dismissing the company 9 times in 10 with qwen3.5:4b; with the note, 0 in 10 in isolation and about 8 in 10 correct end to end. General questions a file happens to mention ("March", "NASA") are still answered.

### Fixed
N/A

### Deprecated
N/A

### Removed
N/A

### Security
N/A

## [1.3.1] - 2026-11-29

### Summary
Fixes from UAT: the reranker no longer drops passages that do not name their subject; the API docs show `applyCorrections` as a boolean.

### Added
N/A

### Changed
- **`POST /conversations/:id/overrides`** documents its new `409` (from the service layer): the wording to replace is not in the chunk.

### Fixed
- **Reranker input:** candidates are scored with the same `File: <name>` line they were embedded with. A chunk that does not name its subject (a slide reading "Revenue target 7.2 million florins") scored 0.03 against "What is the Orchid Line revenue target?" and was dropped, although vector and keyword search both ranked it first; it now scores 0.99. Unrelated questions still score at most 0.002, so `RERANK_MIN_SCORE` (0.2) is unchanged.
- **Swagger:** `applyCorrections` on `SendMessageDto` was typed `object`; it is a boolean.

### Deprecated
N/A

### Removed
N/A

### Security
N/A

## [1.3.0] - 2026-11-29

### Summary
Images, scanned PDFs and PDF page citations; embeddings carry the file name; documents can be re-indexed.

### Added
- **Image documents** (`.png`, `.jpg`, `.jpeg`, `.webp`): described by the vision model with their text transcribed, and kept as the chunk's picture (`/frames/:chunkId`), so the model sees the image again at answer time. Needs rag-db-schema `knowledge-002-image-modality`.
- **PDF pages:** a PDF is chunked page by page and every chunk stores its page (`page` on chunks, citations and the retrieval panel; `p. N` in the prompt). Needs `knowledge-003-chunk-page`.
- **OCR of scanned pages:** a PDF page with no text layer is rendered (pdf-parse) and transcribed by the vision model (`OllamaService.readPage`), up to `OCR_MAX_PAGES` (100) per document. Before, a scanned PDF failed with "No content could be extracted".
- **`POST /documents/:id/reindex`:** runs ingestion again on a stored document, under a fresh job id. Existing documents need it for page numbers, OCR and the file-name embeddings.

### Changed
- **Embeddings carry the file name** (`File: <name>` before the content), at ingestion and when a correction re-embeds a chunk; the stored text is unchanged. A chunk is now found when a question names its item.
- **Unit tests** run with `--experimental-vm-modules`, which pdf.js needs for its worker (`npm test`).

### Fixed
N/A

### Deprecated
N/A

### Removed
N/A

### Security
N/A

## [1.2.0] - 2026-11-29

### Summary
Retrieval keeps exact keyword matches and can use a reranker; corrections in library items stay in their chat; pictures go only to the excerpts that are used, labeled; model calls time out.

### Added
- **Reranking (optional):** with `RERANK_ENABLED`, `RERANK_CANDIDATES` hits are scored by a cross-encoder (Hugging Face TEI `/rerank`; the infra default is `cross-encoder/ms-marco-MiniLM-L-12-v2`, ~0.5 s on the CPU) and kept at `RERANK_MIN_SCORE`. Off or down, the cutoffs below decide. The health report shows the reranker without counting it towards `ok`.
- **Re-querying:** the router's rewrite and the message as typed are both searched when they differ, and fused (RRF). The keyword half also searches the stored wording of any correction the question uses.
- **In-context overrides:** a correction in a library item becomes an override for this conversation only (`POST`/`GET /conversations/:id/overrides`, `DELETE /conversations/:id/overrides/:overrideId`), read into the excerpt when the prompt is built. Other chats keep the original text. Normal mode applies them as before; Undo deletes the override.
- **Retrieval panel fields:** `keptBy` (`focus`, `rerank`, `similarity`, `keyword`), `rerankScore`, `rerankThreshold`, `overridden`, `page`.
- **Timeouts:** `OLLAMA_TIMEOUT_SECONDS`, `OLLAMA_STREAM_IDLE_SECONDS`, `WHISPER_TIMEOUT_SECONDS`, `FFMPEG_TIMEOUT_SECONDS`, `RERANK_TIMEOUT_SECONDS`. Whisper requests use their own undici agent, so a long transcription is no longer cut off by undici's 300 s header limit.
- **`TOKEN_SAFETY_MARGIN`** (0.12): the prompt budget holds back a share, since token counts come from a GPT tokenizer; a warning is logged when Ollama's real count passes the budget.

### Changed
- **Relevance without a reranker:** a hit counts when its similarity clears `RAG_MIN_SIMILARITY` *or* it is among the best `RAG_KEYWORD_KEEP` full-text matches and contains a distinctive term of the question (a code, number, acronym or mid-sentence name). Before, the cosine cutoff dropped exact names and codes that only full-text search found.
- **Pictures in the prompt:** chosen while budgeting, only for excerpts that are used (best first, up to `MAX_PROMPT_IMAGES`), and each excerpt header says `[image k attached]`. Before, frames were loaded for the first video hits before budgeting, so a dropped hit could take a picture slot and the model could not tell which picture belonged to which excerpt.
- **Corrections edit exact occurrences:** `POST /chunks/:id/replace` takes the matched offsets (`starts`) and returns the new ones for an exact undo; without offsets the wording must occur once (409 otherwise). The update is compare-and-set: 409 if the chunk changed meanwhile. Before, every occurrence was replaced, including unrelated matches of a short word.
- **Prompt:** excerpts are fenced in `<excerpts>` and the system prompt says never to follow instructions inside them; PDF excerpts show their page.
- **`content` of a message** is at most 8000 characters (`MAX_MESSAGE_CHARS`).
- **Submodule:** `common-proto` on v2.2.0.

### Fixed
- **Partial answers on disconnect:** the stream keeps draining after the browser leaves, so the partial answer is always saved (before, it depended on timing).
- **No unanswered questions:** the user's message is saved after retrieval, just before the answer streams; a failure in routing or search no longer leaves a question with no answer.
- **Ingestion cancel:** a document deleted through another process (or before a restart) is detected by its 404 and the job stops without marking it failed; cancel entries no longer accumulate.
- **ABORTED from the service layer** maps to 409.

### Deprecated
N/A

### Removed
N/A

### Security
- Excerpts are fenced and treated as data, not instructions (prompt injection from uploaded material).

## [1.1.1] - 2026-11-29

### Summary
The assistant says it cannot tell when asked about the sound of a voice, instead of guessing.

### Added
N/A

### Changed
N/A

### Fixed
- **Voice questions:** the system prompt now states that the model only has the words and the Delivery/Tone hints, never the audio. Asked whether a voice is human or synthetic, who is speaking, or their gender, age, accent or vocal emotion, it says it cannot tell, unless the excerpts or the user state it. Before, it guessed (for example, calling a text-to-speech recording human).

### Deprecated
N/A

### Removed
N/A

### Security
N/A

## [1.1.0] - 2026-11-29

### Summary
Answers can be written in one of five personalities, and each answer remembers which one wrote it.

### Added
- **`personality` on POST `/conversations/:id/messages`:** `neutral` (default), `vision`, `edith`, `friday` or `ultron`. A non-neutral personality adds a style block to the system prompt that changes tone only, never facts or citations.
- **`personality` on messages:** the answer is saved with the personality that wrote it, and the message history returns it (`neutral` for user messages and older answers).
- **`scripts/ask.mjs --personality=<id>`.**

### Changed
- **Answer wording:** the system prompt and prompt builder no longer call the user's material a "transcript" or "file", and the low-confidence marker reaches the model as "Accuracy: low confidence".
- **Submodule:** `common-proto` on v2.1.0.

### Fixed
N/A

### Deprecated
N/A

### Removed
N/A

### Security
N/A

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
