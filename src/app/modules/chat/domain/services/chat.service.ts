import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import { readFile } from 'node:fs/promises';
import {
  Chunk,
  SearchHit,
} from 'src/app/common-proto/messages/domain_knowledge/chunk/chunk_entities';
import type { Document } from 'src/app/common-proto/messages/domain_knowledge/document/document_entities';
import type { Message } from 'src/app/common-proto/messages/domain_conversation/message/message_entities';
import { APP_CONFIG, type AppConfig } from 'src/app/common/configs/app.config';
import { StorageService } from 'src/app/common/services/storage.service';
import { countTokens } from 'src/app/common/utils/token-count.util';
import { OllamaService } from 'src/app/modules/ai/domain/services/ollama.service';
import { IChunkService } from 'src/app/modules/chunk/domain/interfaces/chunk-service.interface';
import { IConversationService } from 'src/app/modules/conversation/domain/interfaces/conversation-service.interface';
import { IMessageService } from 'src/app/modules/conversation/domain/interfaces/message-service.interface';
import { IDocumentService } from 'src/app/modules/document/domain/interfaces/document-service.interface';
import { IChatService } from '../interfaces/chat-service.interface';
import type { AnswerEvent } from '../types/answer-event.types';
import {
  bestMatches,
  isStrongMatch,
  contextAround,
  locatePhrase,
} from '../utils/correction.util';
import {
  Condensed,
  FOCUS_TOP_K,
  FOCUS_WHOLE_MAX_CHUNKS,
  mergeWithFocus,
  parseCondensed,
  recentSentFiles,
  Route,
  ROUTES,
  SentFile,
} from '../utils/focus.util';
import {
  buildPrompt,
  ContextHit,
  HistoryTurn,
  InventoryItem,
  NumberedHit,
} from '../utils/prompt-builder.util';
import { resolveRoute } from '../utils/route.util';
import { namedItems } from '../utils/named-items.util';
import { applyCorrection, isConfident } from '../utils/apply-correction.util';
import {
  namesUnreferencedItem,
  ARCHIVE_QUESTIONS,
  dropNearDuplicates,
  inventorySuggestions,
  MAX_ASKED_BEFORE,
  parseSuggestions,
  SUGGESTIONS_FORMAT,
  SUGGESTIONS_PROMPT,
  suggestionsContext,
} from '../utils/suggestions.util';

import { Personality, systemPrompt } from '../utils/personality.util';
import {
  Citation,
  CorrectionView,
  MessageAttachment,
  RetrievalView,
  toMessageView,
} from '../utils/views.util';

/** Suggestions are a nicety: never wait longer than this for them (model call + duplicate check). */
const SUGGESTIONS_TIMEOUT_MS = 5000;

const CONDENSE_PROMPT = `First choose a route for the user's latest message:
- "inventory": it asks what the user has shared or uploaded: which items, how many, what kinds, the newest or longest one (for example "what files do I have?", "how many recordings are there?", "list my documents").
- "general": only greetings, thanks, small talk, creative writing or arithmetic (for example "hi", "thanks!", "write a haiku about rain", "what is 12 times 7?").
- "content": everything else, including any question about facts, people, names, dates, numbers, codes, projects or policies, because the shared material may answer it (for example "what does the policy say about sick leave?", "summarize the song", "who leads the rollout?", "what is the codename of the launch?"). When unsure, choose "content".
Then rewrite the user's latest message as one standalone search query that can be understood without the conversation.
Resolve pronouns and references using the conversation. Keep names, numbers and key terms.
Also say which of the files the user recently sent the latest message is about, or "none".
Choose a file only when the message refers to it ("this file", "the song", "it", or its content), not just because it was sent earlier.
If the latest message corrects what a file says (for example a misheard lyric or word), set "corrects_file" to true, "right" to the user's corrected wording and "wrong" to the wrong words as the assistant or the transcript had them; use a few words of context on both so the phrase is unique (for example "top of my mind" and "top of my lip"). Otherwise set "corrects_file" to false and leave both empty.
If the latest message states a fact about a file (artist, title, speaker, date), set "fact" to a short "Label: value" note using the user's words, such as "Artist: <name>". Otherwise leave it empty.
Reply as JSON: {"route": "content" | "inventory" | "general", "corrects_file": true or false, "wrong": "...", "right": "...", "fact": "...", "query": "...", "file": "<file name>" or "none"}.`;

@Injectable()
export class ChatService extends IChatService {
  private readonly logger = new Logger(ChatService.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly documentService: IDocumentService,
    private readonly chunkService: IChunkService,
    private readonly conversationService: IConversationService,
    private readonly messageService: IMessageService,
    private readonly ollama: OllamaService,
    private readonly storage: StorageService,
  ) {
    super();
  }

  /**
   * The RAG loop for one user message:
   * condense -> embed -> hybrid search -> threshold -> budgeted prompt -> stream -> persist.
   */
  async *answer(
    conversationId: string,
    text: string,
    signal: AbortSignal,
    attachmentIds: string[] = [],
    personality: Personality = 'neutral',
    applyCorrections = false,
  ): AsyncGenerator<AnswerEvent> {
    const past = await this.messageService.listMessages(conversationId);
    const attachments = await this.resolveAttachments(
      conversationId,
      attachmentIds,
    );
    await this.messageService.createMessage({
      conversationId,
      role: 'user',
      content: text,
      citationsJson: '',
      attachmentsJson: JSON.stringify(attachments),
      promptTokens: 0,
      completionTokens: 0,
      personality: '',
    });
    if (past.length === 0) {
      const title = text.replace(/\s+/g, ' ').trim().slice(0, 60);
      await this.conversationService.renameConversation(conversationId, title);
    }

    // Earlier answers lose their [n] markers: those numbers pointed at excerpts that
    // are not in this prompt, and small models otherwise keep copying the pattern.
    const history: HistoryTurn[] = past.map((m) => ({
      role: m.role as HistoryTurn['role'],
      content: m.content.replace(/\s?\[\d+\]/g, ''),
    }));

    // 1. Route, then condense. One call decides which retriever answers the message
    //    (content search, a structured lookup of what was shared, or none) and
    //    rewrites a follow-up like "and the second one?" into a standalone query.
    //    It also says which recently sent file, if any, the message is about.
    //    It runs on the first message too, where there is nothing to rewrite, so the
    //    first message is searched as typed.
    const sentFiles = recentSentFiles(past.map(toMessageView));
    const routedAt = Date.now();
    const condensed: Condensed = await this.condense(history, text, sentFiles);
    const routeMs = Date.now() - routedAt;
    const query = history.length ? condensed.query : text;
    // What this chat can search: its attachments, then the library (ready only).
    const searchable = await this.searchable(conversationId);
    // Items the message names ("Summarize Velora Oct SOA.pdf"), as typed and as
    // the router rewrote it: a name is not similar in meaning to its content, so
    // without this the item's chunks fall under the cutoff.
    const named = [
      ...new Set([
        ...namedItems(text, searchable),
        ...(history.length ? namedItems(condensed.query, searchable) : []),
      ]),
    ];
    const routed = resolveRoute(condensed, {
      pointedAt: [...attachmentIds, ...named],
    });

    // Files the user points at: sent with this message, named in it, or matched
    // by the router among recently sent files.
    const focusFileIds = [
      ...new Set([
        ...attachments.map((a) => a.documentId),
        ...named,
        ...(condensed.fileId ? [condensed.fileId] : []),
      ]),
    ];

    // 2-3. Content route: embed the query and run hybrid search over the library and
    //      this chat's attachments, plus a search limited to the files the user points at.
    //      Inventory route: list what was shared (metadata, not similarity).
    //      General route: no retrieval. (Letting the similarity search overrule a
    //      "general" decision was tried and rejected: greetings and haiku requests
    //      clear the cutoff against song lyrics, so the router is the better judge.)
    const route = routed;
    let hits: SearchHit[] = [];
    let focusHits: SearchHit[] = [];
    let inventory: InventoryItem[] | undefined;
    if (route === 'content') {
      [hits, focusHits] = await this.search(
        query,
        conversationId,
        focusFileIds,
        searchable,
      );
    } else if (route === 'inventory') {
      inventory = searchable.map((d) => ({
        filename: d.filename,
        modality: d.modality,
        durationMs: d.durationMs,
        scope: d.scope,
      }));
    }
    this.logger.log(
      `route ${route}${route === condensed.route ? '' : ` (router said ${condensed.route})`}` +
        (inventory ? `: ${inventory.length} item(s)` : '') +
        ` (router ${routeMs} ms${history.length ? '' : ', first message'})`,
    );

    // 4. Only use uploads when they are relevant: chunks of a file the user points at
    //    always qualify (similarity cannot tell "summarize this file" from an
    //    unrelated question); everything else must clear the similarity cutoff.
    const merged = mergeWithFocus(hits, focusHits, this.config.minSimilarity);

    // A correction or stated fact: propose edits for the user to confirm, and
    // tell the model plainly in this turn (earlier answers may say otherwise).
    const lastAnswer = [...past].reverse().find((m) => m.role === 'assistant');
    const cited = lastAnswer ? toMessageView(lastAnswer).citations : [];
    // Where to look for the misheard words: the files the user points at, the
    // files the previous answer cited, then the files retrieved for this message.
    const correctionDocIds = [
      ...new Set([
        ...focusFileIds,
        ...cited.map((c) => c.documentId),
        ...merged.relevant.map((h) => h.chunk!.documentId),
      ]),
    ].slice(0, MAX_CORRECTION_FILES);
    const proposal = await this.proposeCorrection(
      condensed,
      cited,
      focusFileIds,
      correctionDocIds,
      sentFiles,
    );
    if (condensed.correction || condensed.fact)
      this.logger.log(
        `correction ${JSON.stringify(condensed.correction)} fact ${JSON.stringify(condensed.fact)}: ` +
          `${proposal?.edits.length ?? 0} edit(s) in ${correctionDocIds.length} file(s)`,
      );
    if (proposal) yield { event: 'correction', data: proposal };

    const prompt = buildPrompt({
      instructions: correctionInstructions(condensed),
      system: systemPrompt(personality),
      history,
      hits: await this.withKeyframes(
        merged.relevant.map((h) => ({
          ...toContextHit(h),
          focus: merged.focusIds.has(h.chunk!.id),
        })),
      ),
      question: text,
      inventory,
      budgetTokens: this.config.numCtx - this.config.answerReserveTokens,
      tokensPerImage: this.config.imageTokens,
      count: countTokens,
    });

    yield {
      event: 'retrieval',
      data: this.retrievalView(
        route,
        inventory,
        query,
        merged.all,
        merged.focusIds,
        prompt.used,
        prompt,
      ),
    };

    // 5. Stream the answer, then persist it with Ollama's real token counts.
    let answer = '';
    let usage = { promptTokens: 0, completionTokens: 0 };
    try {
      for await (const e of this.ollama.chatStream(prompt.messages, signal)) {
        if (e.type === 'token') {
          answer += e.text;
          yield { event: 'token', data: { text: e.text } };
        } else {
          usage = {
            promptTokens: e.promptTokens,
            completionTokens: e.completionTokens,
          };
        }
      }
    } catch (e) {
      if (!signal.aborted) throw e;
      this.logger.log('Client disconnected; saving the partial answer');
    }

    // Drop citation numbers that point at no excerpt (the model sometimes invents them).
    const valid = new Set(prompt.used.map((h) => h.n));
    answer = answer.replace(/\s?\[(\d+)\](?!\()/g, (m, n: string) =>
      valid.has(Number(n)) ? m : '',
    );
    const citations = prompt.used.map((h) => toCitation(h, answer));
    const saved = await this.messageService.createMessage({
      conversationId,
      role: 'assistant',
      content: answer,
      citationsJson: JSON.stringify(citations),
      attachmentsJson: '',
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      // Saved so the chat keeps showing who wrote it after the user switches.
      personality,
    });

    yield {
      event: 'done',
      data: {
        message: toMessageView(saved),
        usage: { ...usage, estimatedPromptTokens: prompt.estimatedTokens },
      },
    };

    // 6. Normal mode: a confident correction is applied without asking (the
    //    answer already used it). Developer mode confirms on a card instead, and a
    //    correction that is not confident is asked about in plain words.
    if (
      applyCorrections &&
      proposal &&
      isConfident(proposal) &&
      !signal.aborted
    ) {
      const applied = await applyCorrection(proposal, {
        replaceInChunk: (id, before, after) =>
          this.chunkService.replaceInChunk(id, before, after),
        getNote: async (id) =>
          (await this.documentService.getDocument(id)).note,
        setNote: (id, note) =>
          this.documentService.updateDocumentNote(id, note),
        onSkip: (what, err) =>
          this.logger.warn(`correction not applied (${what}): ${err.message}`),
      });
      this.logger.log(
        `correction applied: ${applied.edits.length} edit(s)${applied.note ? ' + note' : ''}`,
      );
      if (applied.edits.length || applied.note) {
        yield { event: 'correction-applied', data: applied };
      }
    }

    // 7. Follow-up suggestions, after the answer is saved and shown.
    if (this.config.suggestionsEnabled && !signal.aborted) {
      let items: string[] = [];
      if (route === 'inventory') {
        items = inventorySuggestions(inventory ?? []);
      } else if (route === 'content') {
        // Grounded in what the answer cited; if it cited nothing, in what it was given.
        const cited = prompt.used.filter((h) =>
          citations.some((c) => c.n === h.n && c.cited),
        );
        const excerpts = cited.length ? cited : prompt.used;
        items = await this.suggest({
          question: text,
          answer,
          excerpts,
          askedBefore: earlierQuestions(past),
          // This question as typed and as the router rewrote it, which resolves
          // "this song" to the song's name.
          askedNow: [
            text,
            ...(condensed.query !== text ? [condensed.query] : []),
          ],
          referenced: [
            ...excerpts.map((h) => h.filename),
            ...attachments.map((a) => a.filename),
            ...referencedFiles(past),
          ],
        });
      }
      if (items.length && !signal.aborted) {
        yield { event: 'suggestions', data: { items } };
      }
    }
  }

  /**
   * Three follow-up questions grounded in the given excerpts, none of them a
   * question already asked (word for word or reworded: checked by embedding
   * similarity, each asked question resolved to the items it was about). Any
   * failure, or the whole step taking over SUGGESTIONS_TIMEOUT_MS, means no
   * suggestions, never an error.
   */
  private async suggest(input: {
    question: string;
    answer: string;
    excerpts: NumberedHit[];
    askedBefore: string[];
    askedNow: string[];
    /** Filenames this chat has referenced: the only ones a suggestion may name. */
    referenced: string[];
  }): Promise<string[]> {
    const { question, answer, excerpts, askedBefore, askedNow, referenced } =
      input;
    if (excerpts.length === 0) return [];
    const startedAt = Date.now();
    let timer: NodeJS.Timeout | undefined;
    const work = async () => {
      const reply = await this.ollama.complete(
        [
          { role: 'system', content: SUGGESTIONS_PROMPT },
          {
            role: 'user',
            content: suggestionsContext(
              question,
              answer,
              excerpts,
              askedBefore,
            ),
          },
        ],
        { maxTokens: 160, temperature: 0.3, format: SUGGESTIONS_FORMAT },
      );
      const candidates = parseSuggestions(reply, [
        question,
        ...askedBefore,
      ]).filter((s) => {
        const other = namesUnreferencedItem(s, referenced);
        if (other) this.logger.log(`suggestion dropped (other item): "${s}"`);
        return !other;
      });
      return dropNearDuplicates(
        candidates,
        [...askedNow, ...askedBefore],
        (texts) => this.ollama.embedDocuments(texts),
        {
          avoid: ARCHIVE_QUESTIONS,
          onDrop: (text, reason, sim, matched) =>
            this.logger.log(
              `suggestion dropped (${reason}): "${text}" ~ "${matched}" (${sim.toFixed(3)})`,
            ),
        },
      );
    };
    try {
      const items = await Promise.race([
        work(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('timed out')),
            SUGGESTIONS_TIMEOUT_MS,
          );
        }),
      ]);
      this.logger.log(
        `suggestions: ${items.length} in ${Date.now() - startedAt} ms`,
      );
      return items;
    } catch (e) {
      this.logger.warn(`suggestions skipped: ${(e as Error).message}`);
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Attaches the real keyframe of the best video hits, so the vision model sees
   * the frame and not only its caption. Capped, since each image costs context.
   */
  private async withKeyframes(hits: ContextHit[]): Promise<ContextHit[]> {
    let budget = this.config.maxPromptImages;
    const out: ContextHit[] = [];
    for (const h of hits) {
      if (!h.framePath || budget <= 0) {
        out.push(h);
        continue;
      }
      try {
        const image = await readFile(this.storage.fromRelative(h.framePath));
        out.push({ ...h, images: [image.toString('base64')] });
        budget--;
      } catch (e) {
        this.logger.warn(`keyframe ${h.framePath}: ${(e as Error).message}`);
        out.push(h);
      }
    }
    return out;
  }

  async assertAttachmentsReady(
    conversationId: string,
    attachmentIds: string[],
  ): Promise<void> {
    const busy: string[] = [];
    for (const id of [...new Set(attachmentIds)]) {
      const d = await this.documentService.getDocument(id).catch(() => null);
      if (!d || d.conversationId !== conversationId) continue;
      if (d.status !== 'ready' && d.status !== 'failed')
        busy.push(`${d.filename} (${d.status})`);
    }
    if (busy.length)
      throw new ConflictException(
        `Still processing: ${busy.join(', ')}. Send the message once ${busy.length > 1 ? 'they are' : 'it is'} ready.`,
      );
  }

  /**
   * The files sent with a message, for display on it. Ids that do not exist
   * or belong to another conversation are ignored.
   */
  private async resolveAttachments(
    conversationId: string,
    ids: string[],
  ): Promise<MessageAttachment[]> {
    const out: MessageAttachment[] = [];
    for (const id of [...new Set(ids)]) {
      try {
        const d = await this.documentService.getDocument(id);
        if (d.conversationId !== conversationId) continue;
        out.push({
          documentId: d.id,
          filename: d.filename,
          modality: d.modality,
        });
      } catch {
        this.logger.warn(
          `attachment ${id} not found; not recorded on the message`,
        );
      }
    }
    return out;
  }

  /**
   * Finds where the user's correction belongs: first in the chunks the
   * previous answer cited (what the user is most likely correcting), then in
   * every chunk of `documentIds`. Returns null when there is nothing to propose.
   */
  private async proposeCorrection(
    condensed: Condensed,
    cited: Citation[],
    focusFileIds: string[],
    documentIds: string[],
    sentFiles: SentFile[],
  ): Promise<CorrectionView | null> {
    const edits: CorrectionView['edits'] = [];
    if (condensed.correction) {
      const { wrong, right } = condensed.correction;
      const candidates = new Map<
        string,
        Chunk & { filename: string; modality: string }
      >();
      for (const c of cited) {
        if (candidates.has(c.chunkId)) continue;
        const chunk = await this.chunkService
          .getChunk(c.chunkId)
          .catch(() => null);
        if (chunk)
          candidates.set(chunk.id, {
            ...chunk,
            filename: c.filename,
            modality: c.modality,
          });
      }
      for (const documentId of documentIds) {
        const doc = await this.documentService
          .getDocument(documentId)
          .catch(() => null);
        if (!doc) continue;
        const chunks = await this.chunkService.listChunks(documentId);
        for (const chunk of chunks) {
          if (!candidates.has(chunk.id))
            candidates.set(chunk.id, {
              ...chunk,
              filename: doc.filename,
              modality: doc.modality,
            });
        }
      }
      // Each chunk's best match, then only the best of those: a similar line
      // elsewhere is not the one the user meant (a repeated chorus ties).
      const found = [...candidates.values()].flatMap((chunk) =>
        locatePhrase(chunk.content, wrong, right).map((m) => ({ ...m, chunk })),
      );
      const seen = new Set<string>();
      for (const { chunk, ...m } of bestMatches(found)) {
        const key = `${chunk.id}:${m.before}`;
        if (seen.has(key)) continue;
        seen.add(key);
        edits.push({
          chunkId: chunk.id,
          documentId: chunk.documentId,
          filename: chunk.filename,
          modality: chunk.modality,
          startMs: chunk.startMs,
          endMs: chunk.endMs,
          before: m.before,
          after: m.after,
          context: contextAround(chunk.content, m),
          occurrences: chunk.content.split(m.before).length - 1,
          confident: isStrongMatch(m),
        });
      }
    }

    // A stated fact goes to the file the message is about, else the one last cited.
    let note: CorrectionView['note'] = null;
    if (condensed.fact) {
      const target =
        sentFiles.find((f) => f.documentId === focusFileIds[0]) ??
        (cited[0]
          ? { documentId: cited[0].documentId, filename: cited[0].filename }
          : null);
      if (target) note = { ...target, text: condensed.fact };
    }

    if (edits.length === 0 && !note) return null;
    return {
      wrong: condensed.correction?.wrong ?? '',
      right: condensed.correction?.right ?? '',
      edits: edits.slice(0, MAX_PROPOSED_EDITS),
      note,
    };
  }

  private async condense(
    history: HistoryTurn[],
    latest: string,
    files: SentFile[],
  ): Promise<Condensed> {
    const transcript = history.length
      ? history
          .slice(-6)
          .map(
            (t) =>
              `${t.role === 'user' ? 'User' : 'Assistant'}: ${t.content.slice(0, 500)}`,
          )
          .join('\n')
      : '(none)';
    const names = files.map((f) => f.filename);
    const fileList = names.length
      ? names.map((n) => `- ${n}`).join('\n')
      : '(none)';
    try {
      const reply = await this.ollama.complete(
        [
          { role: 'system', content: CONDENSE_PROMPT },
          {
            role: 'user',
            content: `Conversation:\n${transcript}\n\nFiles the user recently sent:\n${fileList}\n\nLatest message: ${latest}`,
          },
        ],
        {
          maxTokens: 200,
          temperature: 0,
          // Structured output: the file must be one of the names offered, or "none".
          // The correction fields come first: deciding them before writing the
          // query made the 4B model catch 6/6 corrections instead of 2/6.
          // The route comes first, for the same reason: decided before the query.
          format: {
            type: 'object',
            properties: {
              route: { type: 'string', enum: [...ROUTES] },
              corrects_file: { type: 'boolean' },
              wrong: { type: 'string' },
              right: { type: 'string' },
              fact: { type: 'string' },
              query: { type: 'string' },
              file: { type: 'string', enum: [...names, 'none'] },
            },
            required: [
              'route',
              'corrects_file',
              'wrong',
              'right',
              'fact',
              'query',
              'file',
            ],
          },
        },
      );
      return parseCondensed(reply, latest, files);
    } catch (e) {
      this.logger.warn(
        `Query condensing failed, using the raw message: ${(e as Error).message}`,
      );
      return {
        route: 'content',
        query: latest,
        fileId: null,
        correction: null,
        fact: null,
      };
    }
  }

  /**
   * Hybrid search over everything in scope, plus a search limited to the files
   * the user points at. A small pointed-at item comes whole, in document order
   * (FOCUS_WHOLE_MAX_CHUNKS); larger ones give their FOCUS_TOP_K best chunks.
   */
  private async search(
    query: string,
    conversationId: string,
    focusFileIds: string[],
    searchable: Document[],
  ): Promise<[SearchHit[], SearchHit[]]> {
    const embedding = await this.ollama.embedQuery(query);
    const chunkCount = new Map(searchable.map((d) => [d.id, d.chunkCount]));
    const whole = focusFileIds.filter((id) => {
      const n = chunkCount.get(id) ?? 0;
      return n > 0 && n <= FOCUS_WHOLE_MAX_CHUNKS;
    });
    const partial = focusFileIds.filter((id) => !whole.includes(id));
    const searchIn = (documentIds: string[], topK: number) =>
      this.chunkService.searchChunks({
        embedding,
        queryText: query,
        conversationId,
        topK,
        documentIds,
      });
    const [hits, wholeHits, partialHits] = await Promise.all([
      searchIn([], this.config.topK),
      // One search per whole item, sized to its chunk count, then put back in
      // reading order (chunkIndex) so a summary follows the document.
      Promise.all(
        whole.map((id) =>
          searchIn([id], chunkCount.get(id)!).then((h) =>
            h.sort((x, y) => x.chunk!.chunkIndex - y.chunk!.chunkIndex),
          ),
        ),
      ).then((lists) => lists.flat()),
      partial.length
        ? searchIn(partial, FOCUS_TOP_K)
        : Promise.resolve([] as SearchHit[]),
    ]);
    return [hits, [...wholeHits, ...partialHits]];
  }

  /**
   * What this chat can search, for the inventory route and for matching named
   * items: ready items the user has shared, this chat's attachments first, then
   * the library, newest first. Other chats' attachments are private to them. A
   * failed list only drops its part.
   */
  private async searchable(conversationId: string): Promise<Document[]> {
    const load = (filter: { scope: string; conversationId?: string }) =>
      this.documentService.listDocuments(filter).catch((err: Error) => {
        this.logger.warn(
          `searchable items (${filter.scope}) unavailable: ${err.message}`,
        );
        return [] as Document[];
      });
    const [attached, library] = await Promise.all([
      load({ scope: 'conversation', conversationId }),
      load({ scope: 'library' }),
    ]);
    const newestFirst = (x: Document, y: Document) =>
      y.createdAt.localeCompare(x.createdAt);
    const seen = new Set<string>();
    return [...attached.sort(newestFirst), ...library.sort(newestFirst)].filter(
      (d) => d.status === 'ready' && !seen.has(d.id) && !!seen.add(d.id),
    );
  }

  private retrievalView(
    route: Route,
    inventory: InventoryItem[] | undefined,
    query: string,
    hits: SearchHit[],
    focusIds: Set<string>,
    used: NumberedHit[],
    prompt: { estimatedTokens: number; historyTurns: number },
  ): RetrievalView {
    const nById = new Map(used.map((h) => [h.chunkId, h.n]));
    return {
      route,
      ...(inventory ? { items: inventory } : {}),
      query,
      threshold: this.config.minSimilarity,
      estimatedPromptTokens: prompt.estimatedTokens,
      historyTurns: prompt.historyTurns,
      hits: hits.map((h) => {
        const c = h.chunk!;
        const n = nById.get(c.id) ?? null;
        return {
          chunkId: c.id,
          documentId: c.documentId,
          filename: h.filename,
          modality: h.modality,
          content: c.content,
          startMs: c.startMs,
          endMs: c.endMs,
          similarity: h.similarity,
          vectorRank: h.vectorRank,
          textRank: h.textRank,
          rrfScore: h.rrfScore,
          tokenCount: c.tokenCount,
          hasFrame: !!c.framePath,
          n,
          focus: focusIds.has(c.id),
          reason:
            n !== null
              ? 'used'
              : !focusIds.has(c.id) && h.similarity < this.config.minSimilarity
                ? 'below-threshold'
                : 'over-budget',
        };
      }),
    };
  }
}

/** Cards beyond this many would be noise; the inspector handles bulk fixes. */
const MAX_PROPOSED_EDITS = 8;
/** Files whose chunks are searched for the words the user corrected. */
const MAX_CORRECTION_FILES = 3;

/**
 * Lines for this turn's prompt when the user corrects a transcript or states a
 * fact. Stated in the question itself because a small model otherwise sides
 * with the excerpt and with its own earlier answers.
 */
export function correctionInstructions(c: Condensed): string[] {
  const lines: string[] = [];
  if (c.correction) {
    const what = c.correction.wrong
      ? `"${c.correction.wrong}" should be "${c.correction.right}"`
      : `the right wording is "${c.correction.right}"`;
    lines.push(
      `Correction from the user: ${what}. Treat the corrected wording as right, even where an excerpt or an earlier answer says otherwise; acknowledge it briefly (for example, that it was misheard) and use it from now on.`,
    );
  }
  if (c.fact) {
    lines.push(`The user states: "${c.fact}". Treat it as true for that item.`);
  }
  return lines;
}

/** Filenames this chat referenced before: sent with its messages or cited by its answers. */
function referencedFiles(past: Message[]): string[] {
  return past.flatMap((m) => {
    const view = toMessageView(m);
    return [
      ...view.attachments.map((a) => a.filename),
      ...view.citations.filter((c) => c.cited).map((c) => c.filename),
    ];
  });
}

/** The user's earlier questions in this chat, newest first. */
function earlierQuestions(past: Message[]): string[] {
  return past
    .filter((m) => m.role === 'user')
    .map((m) => m.content)
    .reverse()
    .slice(0, MAX_ASKED_BEFORE);
}

function toContextHit(h: SearchHit): ContextHit {
  const c = h.chunk!;
  return {
    chunkId: c.id,
    documentId: c.documentId,
    filename: h.filename,
    modality: h.modality,
    content: c.content,
    startMs: c.startMs,
    endMs: c.endMs,
    similarity: h.similarity,
    framePath: c.framePath || undefined,
    note: h.note,
    edited: c.edited,
  };
}

function toCitation(h: NumberedHit, answer: string): Citation {
  return {
    n: h.n,
    chunkId: h.chunkId,
    documentId: h.documentId,
    filename: h.filename,
    modality: h.modality,
    startMs: h.startMs,
    endMs: h.endMs,
    similarity: h.similarity,
    snippet: h.content.slice(0, 280),
    hasFrame: !!h.framePath,
    cited: new RegExp(`\\[${h.n}\\]`).test(answer),
  };
}
