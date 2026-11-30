import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import { readFile } from 'node:fs/promises';
import {
  Chunk,
  ChunkOverride,
  SearchHit,
} from 'src/app/common-proto/messages/domain_knowledge/chunk/chunk_entities';
import type { Document } from 'src/app/common-proto/messages/domain_knowledge/document/document_entities';
import type { Message } from 'src/app/common-proto/messages/domain_conversation/message/message_entities';
import { APP_CONFIG, type AppConfig } from 'src/app/common/configs/app.config';
import { StorageService } from 'src/app/common/services/storage.service';
import { embeddingInput } from 'src/app/common/utils/embedding-input.util';
import { countTokens } from 'src/app/common/utils/token-count.util';
import { OllamaService } from 'src/app/modules/ai/domain/services/ollama.service';
import { RerankerService } from 'src/app/modules/ai/domain/services/reranker.service';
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
  answeredWithoutFiles,
  FOCUS_TOP_K,
  FOCUS_WHOLE_MAX_CHUNKS,
  interleave,
  parseCondensed,
  pointsAtFile,
  REFERENTS,
  recentSentFiles,
  routerFiles,
  Route,
  ROUTES,
  SentFile,
} from '../utils/focus.util';
import {
  attachImages,
  BuiltPrompt,
  buildPrompt,
  ContextHit,
  HistoryTurn,
  InventoryItem,
  NumberedHit,
  PromptInput,
  withPictures,
} from '../utils/prompt-builder.util';
import { cleanAnswer } from '../utils/answer-cleanup.util';
import { spellingVariant } from '../utils/spelling-variant.util';
import {
  FILE_CHECK_SCHEMA,
  FILE_CHECK_SYSTEM,
  fileCheckPrompt,
  FileFinding,
  findingsInstruction,
  parseFileCheck,
} from '../utils/file-check.util';
import {
  bShare,
  ENCYCLOPEDIA_PROBE,
  FILE_AWARE_MAX_CHARS,
  FILE_AWARE_PROBE,
  GENERAL_ONLY_PROBE,
  isGeneralKnowledge,
  yesShare,
} from '../utils/familiarity.util';
import { applyOverrides, expandWithOverrides } from '../utils/override.util';
import {
  answerSupports,
  distinctiveTerms,
  fuseHitLists,
  type Mention,
  mentionedFiles,
  selectRelevant,
} from '../utils/relevance.util';
import {
  ACROSS_FILES_INSTRUCTION,
  ACROSS_FILES_MAX,
  asksAboutChat,
  asksAcrossFiles,
  asksWhichKind,
  resolveRoute,
} from '../utils/route.util';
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
  CONVERSATION_SUGGESTIONS_PROMPT,
  aboutFiles,
  suggestionsContext,
} from '../utils/suggestions.util';

import { Personality, systemPrompt } from '../utils/personality.util';
import {
  Citation,
  CorrectionView,
  KeptBy,
  MessageAttachment,
  RetrievalView,
  toMessageView,
} from '../utils/views.util';

/** Suggestions are a nicety: never wait longer than this for them (model call + duplicate check). */
const SUGGESTIONS_TIMEOUT_MS = 5000;

/** Separates the excerpts of one file in a file-by-file check. */
const PARAGRAPH = String.fromCharCode(10, 10);

/** Marks, for the router, a last answer that used none of the user's files. */
const GENERAL_ANSWER_MARK = '(general knowledge, no files used)';

const CONDENSE_PROMPT = `First choose a route for the user's latest message:
- "inventory": it asks what the user has shared or uploaded: which items, how many, what kinds, the newest or longest one (for example "what files do I have?", "how many recordings are there?", "list my documents").
- "general": only greetings, thanks, small talk, creative writing or arithmetic (for example "hi", "thanks!", "write a haiku about rain", "what is 12 times 7?").
- "content": everything else, including any question about facts, people, names, dates, numbers, codes, projects or policies, because the shared material may answer it (for example "what does the policy say about sick leave?", "summarize the song", "who leads the rollout?", "what is the codename of the launch?"). When unsure, choose "content".
Then say what the latest message refers to:
- "previous_answer": it asks about the assistant's last answer itself: to rephrase, simplify, shorten, expand, continue or explain it, or why it said so (for example "can you explain that more simply?", "tell me more", "why?", "say it shorter").
- "file": it asks about one of the user's files or what is in them.
- "new_question": anything else, including a new question that can be understood on its own.
Then rewrite the user's latest message as one standalone search query that can be understood without the conversation.
Resolve pronouns and references using the conversation. Keep names, numbers and key terms.
Also say which of the files the user recently sent the latest message is about, or "none".
Choose a file only when the message refers to it ("this file", "the song", "it", or its content), not just because it was sent earlier.
A file marked "(sent with the latest message)" is the one "this file", "this picture", "this photo" or "it" means; choose an earlier file only when the message clearly refers to that one (by name, or "the previous photo", "the lasagna picture").
An assistant line marked ${GENERAL_ANSWER_MARK} used none of the user's files: right after it, "that", "it", "this" or "explain more" mean that answer, so rewrite the query about that answer's subject and choose file "none", unless the latest message names or describes a file.
If the latest message corrects what a file says (for example a misheard lyric or word), set "corrects_file" to true, "right" to the user's corrected wording and "wrong" to the wrong words as the assistant or the transcript had them; use a few words of context on both so the phrase is unique (for example "top of my mind" and "top of my lip"). Otherwise set "corrects_file" to false and leave both empty.
If the latest message states a fact about a file (artist, title, speaker, date), set "fact" to a short "Label: value" note using the user's words, such as "Artist: <name>". Otherwise leave it empty.
Reply as JSON: {"route": "content" | "inventory" | "general", "refers_to": "new_question" | "previous_answer" | "file", "corrects_file": true or false, "wrong": "...", "right": "...", "fact": "...", "query": "...", "file": "<file name>" or "none"}.`;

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
    private readonly reranker: RerankerService,
  ) {
    super();
  }

  /** Tokens the prompt may use: the context window, minus the answer, minus a safety margin. */
  private get promptBudget(): number {
    const { numCtx, answerReserveTokens, tokenSafetyMargin } = this.config;
    return Math.floor((numCtx - answerReserveTokens) * (1 - tokenSafetyMargin));
  }

  /**
   * The RAG loop for one user message:
   * condense -> embed -> hybrid search (+ re-query) -> rerank or cutoffs ->
   * overrides -> budgeted prompt with pictures -> stream -> persist.
   *
   * The user's message is saved only once retrieval is done, just before the
   * answer streams: if routing or search fails, nothing is saved and the
   * client shows the error, so the chat never keeps a question with no answer.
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
    const { attachments, unreadable } = await this.resolveAttachments(
      conversationId,
      attachmentIds,
    );
    // Corrections this chat reads into library chunks (in-context overrides).
    const overrides = await this.chunkService
      .listOverrides(conversationId)
      .catch((e: Error) => {
        this.logger.warn(`overrides unavailable: ${e.message}`);
        return [] as ChunkOverride[];
      });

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
    const sentFiles = routerFiles(
      attachments,
      recentSentFiles(past.map(toMessageView)),
    );
    // What this chat can search: its attachments, then the library (ready only).
    const searchable = await this.searchable(conversationId);
    // The last answer came from general knowledge: the router is told so, and
    // "explain that" right after it is not taken as pointing at a file.
    const lastAnswer = [...past].reverse().find((m) => m.role === 'assistant');
    const afterGeneral = answeredWithoutFiles(
      lastAnswer ? toMessageView(lastAnswer) : undefined,
      searchable.map((d) => d.filename),
    );
    const routedAt = Date.now();
    const routerOut: Condensed = await this.condense(
      history,
      text,
      sentFiles,
      afterGeneral,
    );
    const routeMs = Date.now() - routedAt;
    const typedNames = namedItems(text, searchable);
    const chatFileNames = searchable
      .filter((d) => d.scope === 'conversation')
      .map((d) => d.filename);
    // Nothing sent, named or described in the message, and the last answer
    // used no files: a file the router picks (or names in its rewrite) is not
    // forced into the prompt. It can still come in through the search, like
    // any file, if it passes the relevance check.
    // "Which of them mentions a captain?": every file sent in this chat.
    const chatFileIds = searchable
      .filter((d) => d.scope === 'conversation')
      .map((d) => d.id);
    const acrossFiles =
      asksAcrossFiles(text) &&
      chatFileIds.length > 1 &&
      chatFileIds.length <= ACROSS_FILES_MAX;
    const loose =
      afterGeneral &&
      !acrossFiles &&
      attachments.length === 0 &&
      typedNames.length === 0 &&
      !pointsAtFile(text, chatFileNames);
    // In a loose follow-up the router's referent decides the rest:
    //   previous_answer ("explain that more simply"): about the general answer
    //     itself, so it is answered as general, with no retrieval;
    //   file ("who is the tenant?"): this chat's attachments are searched, the
    //     shared library is not (a bank statement matched "how to calculate
    //     15% of 80" in the QA run);
    //   new_question: searched as before.
    // Outside a loose follow-up the referent changes nothing.
    const aboutAnswer = loose && routerOut.refersTo === 'previous_answer';
    const libraryOff = loose && routerOut.refersTo === 'file';
    const condensed: Condensed = loose
      ? {
          ...routerOut,
          fileId: null,
          ...(aboutAnswer ? { route: 'general' as const } : {}),
        }
      : routerOut;
    if (loose)
      this.logger.log(
        `loose follow-up (last answer used no files), refers to ${routerOut.refersTo}` +
          (routerOut.fileId ? '; router file pick not forced' : '') +
          (aboutAnswer ? '; answered as general' : '') +
          (libraryOff ? '; library left out' : ''),
      );
    const query = history.length ? condensed.query : text;
    // Items the message names ("Summarize Velora Oct SOA.pdf"), as typed and as
    // the router rewrote it: a name is not similar in meaning to its content, so
    // without this the item's chunks fall under the cutoff.
    const named = [
      ...new Set([
        ...typedNames,
        ...(history.length && !loose
          ? namedItems(condensed.query, searchable)
          : []),
      ]),
    ];
    const routed = resolveRoute(condensed, {
      pointedAt: [
        ...attachmentIds,
        ...named,
        ...(acrossFiles ? chatFileIds : []),
      ],
    });

    // Files the user points at: sent with this message, named in it, or matched
    // by the router among recently sent files.
    const focusFileIds = [
      ...new Set([
        ...attachments.map((a) => a.documentId),
        ...named,
        ...(condensed.fileId ? [condensed.fileId] : []),
        ...(acrossFiles ? chatFileIds : []),
      ]),
    ];
    if (acrossFiles)
      this.logger.log(
        `a question across this chat's ${chatFileIds.length} files: each is searched, the library is not`,
      );

    // 2-3. Content route: embed the query and run hybrid search over the library and
    //      this chat's attachments, plus a search limited to the files the user points at.
    //      Inventory route: list what was shared (metadata, not similarity).
    //      General route: no retrieval. (Letting the similarity search overrule a
    //      "general" decision was tried and rejected: greetings and haiku requests
    //      clear the cutoff against song lyrics, so the router is the better judge.)
    // "Which file was the video?" is about the kind of item: the list answers it.
    // "What was the first thing I asked?" is about this chat: the chat answers it.
    const aboutChat =
      asksAboutChat(text) &&
      attachments.length === 0 &&
      typedNames.length === 0 &&
      !pointsAtFile(text, chatFileNames);
    // "What is a quokka, the animal?" with qa-quokka-kitchen.mov in the chat:
    // a word of a file's name is the only link to the file. If the model is
    // confident it is general knowledge (familiarity.util), it is answered as
    // such instead of from the file ("I couldn't find what a quokka is in
    // your files"). Only for such messages are the probes run.
    const nameOnly =
      !aboutChat &&
      !acrossFiles &&
      attachments.length === 0 &&
      typedNames.length === 0 &&
      !pointsAtFile(text) &&
      pointsAtFile(text, chatFileNames);
    const generalByName =
      nameOnly &&
      routed !== 'inventory' &&
      (await this.isGeneralKnowledge(
        text,
        await this.firstChunkText(
          searchable.find(
            (d) =>
              d.scope === 'conversation' && pointsAtFile(text, [d.filename]),
          )?.id,
        ),
      ));
    const route: Route =
      aboutChat || generalByName
        ? 'general'
        : asksWhichKind(text)
          ? 'inventory'
          : routed;
    if (route !== routed)
      this.logger.log(
        aboutChat
          ? 'asks about this chat: answered from the chat'
          : generalByName
            ? 'a file name shares a word, but the question is general knowledge'
            : 'asks which item is of a kind: answered from the list',
      );
    let hits: SearchHit[] = [];
    let focusHits: SearchHit[] = [];
    let rerank: Map<string, number> | null = null;
    let inventory: InventoryItem[] | undefined;
    if (route === 'content') {
      // The message points at files (sent with it or named in it): this
      // chat's other attachments are not what it is about. An earlier photo
      // came in beside the one sent, picture and all.
      const pointing = attachments.length > 0 || named.length > 0;
      const elsewhere = new Set([
        ...(pointing
          ? searchable
              .filter(
                (d) =>
                  d.scope === 'conversation' && !focusFileIds.includes(d.id),
              )
              .map((d) => d.id)
          : []),
        ...(libraryOff || acrossFiles
          ? searchable.filter((d) => d.scope === 'library').map((d) => d.id)
          : []),
      ]);
      ({ hits, focusHits, rerank } = await this.search(
        query,
        text,
        conversationId,
        focusFileIds,
        searchable,
        overrides,
        elsewhere,
      ));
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
    //    unrelated question); everything else must pass the reranker, or without
    //    it the similarity cutoff or a top full-text rank (see relevance.util).
    // As typed and as rewritten: the rewrite resolves "it" to a name.
    const keywordTerms = distinctiveTerms(text, query);
    const merged = selectRelevant(hits, focusHits, {
      minSimilarity: this.config.minSimilarity,
      keywordKeep: this.config.keywordKeep,
      keywordTerms,
      rerank,
      rerankMinScore: this.config.rerankMinScore,
      topK: this.config.topK,
    });

    // A correction or stated fact: propose edits for the user to confirm, and
    // tell the model plainly in this turn (earlier answers may say otherwise).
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
    let proposal = await this.proposeCorrection(
      conversationId,
      condensed,
      cited,
      focusFileIds,
      correctionDocIds,
      sentFiles,
    );
    // The user types a name a used recording splits differently
    // ("Bramblecove" / "Bramble Cove"): offered as a question, never applied
    // on its own (its edits are not confident), and the answer is unchanged.
    if (!proposal && !condensed.correction && !condensed.fact) {
      const variant = spellingVariant(
        text,
        merged.relevant.map((h) => h.chunk!.content),
      );
      const offered = variant
        ? await this.proposeCorrection(
            conversationId,
            { ...condensed, correction: variant },
            cited,
            focusFileIds,
            correctionDocIds,
            sentFiles,
          )
        : null;
      if (offered?.edits.length) {
        proposal = {
          ...offered,
          edits: offered.edits.map((e) => ({ ...e, confident: false })),
        };
        this.logger.log(
          `spelling: "${variant!.wrong}" offered as "${variant!.right}" (${offered.edits.length} edit(s))`,
        );
      }
    }
    if (condensed.correction || condensed.fact)
      this.logger.log(
        `correction ${JSON.stringify(condensed.correction)} fact ${JSON.stringify(condensed.fact)}: ` +
          `${proposal?.edits.length ?? 0} edit(s) in ${correctionDocIds.length} file(s)`,
      );
    if (proposal) yield { event: 'correction', data: proposal };

    // This chat's corrections of library chunks, read into the excerpt text.
    const overridesOf = groupByChunk(overrides);
    const overridden = new Set<string>();
    const contextHits = merged.relevant.map((h) => {
      const hit = {
        ...toContextHit(h),
        focus: merged.focusIds.has(h.chunk!.id),
      };
      const o = applyOverrides(hit.content, overridesOf.get(hit.chunkId) ?? []);
      if (!o.applied) return hit;
      overridden.add(hit.chunkId);
      return { ...hit, content: o.content, edited: true };
    });

    // Nothing passed the gate, but the candidates may still mention the
    // question's names or codes ("Glimmerfax" in the handbook, which says
    // nothing about dental insurance): tell the model so, rather than that
    // nothing shared is relevant (see mentionedFiles).
    let mentions: Mention[] =
      route === 'content' && merged.relevant.length === 0
        ? mentionedFiles(
            keywordTerms,
            merged.all.map((h) => ({
              filename: h.filename,
              content: applyOverrides(
                h.chunk!.content,
                overridesOf.get(h.chunk!.id) ?? [],
              ).content,
              // The reranker's evidence; none (off or down) means no mention.
              score: rerank?.get(h.chunk!.id) ?? null,
            })),
          )
        : [];
    // "What is a quokka?" with "Quokka Kitchen" in a file: if the model is
    // confident the question is general knowledge, it is answered as such.
    if (
      mentions.length &&
      (await this.isGeneralKnowledge(
        text,
        merged.all.find((h) => h.filename === mentions[0].filename)?.chunk
          ?.content,
      ))
    ) {
      this.logger.log(
        `no excerpts; files mention ${mentions.map((m) => m.terms.join(', ')).join('; ')}, but the question is general knowledge`,
      );
      mentions = [];
    }
    if (mentions.length)
      this.logger.log(
        `no excerpts; files mention ${mentions.map((m) => `${m.terms.join(', ')}: ${m.filename}`).join('; ')}`,
      );

    // A new general question that no file answers gets only the last
    // question and answer: earlier turns bled into such answers ("wine for
    // lamb" brought up the user's stew recipe 3/10 times; 0/10 with the last
    // pair, which still carries "and 20% of 80?"; harness/history.mjs).
    const freshGeneral =
      !aboutChat &&
      contextHits.length === 0 &&
      !inventory &&
      routerOut.refersTo === 'new_question' &&
      !condensed.correction &&
      !condensed.fact &&
      attachments.length === 0 &&
      typedNames.length === 0 &&
      !pointsAtFile(text, chatFileNames);
    if (freshGeneral && history.length > 2)
      this.logger.log('new general question: only the last turn pair sent');

    // "Which of them ...?": each of this chat's files is checked on its own,
    // then the answer is written from the findings (file-check.util).
    const findings =
      acrossFiles && route === 'content'
        ? await this.checkEachFile(text, contextHits, chatFileIds, signal)
        : [];
    const prompt = await this.withPictures({
      instructions: [
        ...unreadableInstructions(unreadable),
        ...correctionInstructions(condensed),
        ...(acrossFiles && route === 'content'
          ? [
              findings.length
                ? findingsInstruction(findings)
                : ACROSS_FILES_INSTRUCTION,
            ]
          : []),
      ],
      system: systemPrompt(personality),
      history: freshGeneral ? history.slice(-2) : history,
      chatQuestions: aboutChat
        ? past.filter((m) => m.role === 'user').map((m) => m.content)
        : undefined,
      hits: contextHits,
      question: text,
      inventory,
      mentions,
      budgetTokens: this.promptBudget,
      tokensPerImage: this.config.imageTokens,
      maxImages: this.config.maxPromptImages,
      count: countTokens,
    });

    yield {
      event: 'retrieval',
      data: this.retrievalView({
        route,
        inventory,
        query,
        hits: merged.all,
        focusIds: merged.focusIds,
        keptBy: merged.keptBy,
        rerank,
        overridden,
        mentions,
        prompt,
      }),
    };

    // The question is saved now that retrieval worked (see the method comment).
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

    // Without copied picture labels and citation numbers that point at no excerpt.
    answer = cleanAnswer(answer, new Set(prompt.used.map((h) => h.n)));
    const citations = supportedWhenUncited(
      prompt.used.map((h) => toCitation(h, answer)),
      prompt.used,
      answer,
    );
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
    // The budget is an estimate (GPT tokenizer, not the model's): say when the
    // real count went past it, which eats the safety margin.
    const room = this.config.numCtx - this.config.answerReserveTokens;
    if (usage.promptTokens > this.promptBudget)
      this.logger.warn(
        `prompt used ${usage.promptTokens} tokens (estimated ${prompt.estimatedTokens}, ` +
          `budget ${this.promptBudget}, room ${room}); consider raising TOKEN_SAFETY_MARGIN`,
      );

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
        replaceInChunk: (id, before, after, starts) =>
          this.chunkService.replaceInChunk(id, before, after, starts),
        createOverride: (chunkId, before, after) =>
          this.chunkService.createOverride(
            conversationId,
            chunkId,
            before,
            after,
          ),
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
      } else {
        // Grounded in what the answer cited; if it cited nothing, in what it was
        // given; with no excerpts at all (the general route, or an answer from
        // general knowledge), in the conversation itself.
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
   * Three follow-up questions grounded in the given excerpts (or, without any,
   * in the conversation), none of them a question already asked (word for word
   * or reworded: checked by embedding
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
    // No excerpts: suggest from the conversation (CONVERSATION_SUGGESTIONS_PROMPT).
    const system = excerpts.length
      ? SUGGESTIONS_PROMPT
      : CONVERSATION_SUGGESTIONS_PROMPT;
    const startedAt = Date.now();
    let timer: NodeJS.Timeout | undefined;
    const work = async () => {
      const reply = await this.ollama.complete(
        [
          { role: 'system', content: system },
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
        // From the conversation alone, nothing may steer to files it never used.
        const files = !excerpts.length && aboutFiles(s);
        if (files) this.logger.log(`suggestion dropped (about files): "${s}"`);
        return !other && !files;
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
   * Builds the prompt, then attaches the real picture (video keyframe or
   * image item) of exactly the excerpts buildPrompt chose for one, so the
   * vision model sees it and not only its caption. A picture that cannot be
   * read is dropped and the prompt rebuilt without it, so every
   * "[image k attached]" label still matches the k-th image.
   */
  private async withPictures(input: PromptInput): Promise<BuiltPrompt> {
    let hits = input.hits;
    for (;;) {
      const prompt = buildPrompt({ ...input, hits });
      const images: string[] = [];
      const unreadable = new Set<string>();
      for (const h of withPictures(prompt.used)) {
        try {
          const file = await readFile(this.storage.fromRelative(h.framePath!));
          images.push(file.toString('base64'));
        } catch (e) {
          this.logger.warn(`picture ${h.framePath}: ${(e as Error).message}`);
          unreadable.add(h.chunkId);
        }
      }
      if (unreadable.size === 0) return attachImages(prompt, images);
      hits = hits.map((h) =>
        unreadable.has(h.chunkId) ? { ...h, hasFrame: false } : h,
      );
    }
  }

  /**
   * One short structured call per file of this chat, on that file's excerpts
   * only. A file with no excerpt in the prompt is not checked. Any failure
   * leaves the findings empty, and the plain instruction is used instead.
   */
  private async checkEachFile(
    question: string,
    hits: ContextHit[],
    fileIds: string[],
    signal: AbortSignal,
  ): Promise<FileFinding[]> {
    const byFile = fileIds
      .map((id) => hits.filter((h) => h.documentId === id))
      .filter((hs) => hs.length > 0);
    try {
      const findings: FileFinding[] = [];
      // One at a time: the GPU runs one generation anyway.
      for (const hs of byFile) {
        if (signal.aborted) break;
        const fileText = hs.map((h) => h.content).join(PARAGRAPH);
        const reply = await this.ollama.complete(
          [
            { role: 'system', content: FILE_CHECK_SYSTEM },
            {
              role: 'user',
              content: fileCheckPrompt(question, hs[0].filename, fileText),
            },
          ],
          { maxTokens: 120, temperature: 0, format: FILE_CHECK_SCHEMA },
        );
        findings.push(parseFileCheck(reply, hs[0].filename, fileText));
      }
      this.logger.log(
        `checked ${findings.length} file(s) one by one: ${findings.filter((f) => f.answers).length} answer`,
      );
      return findings;
    } catch (e) {
      this.logger.warn(`file-by-file check failed: ${(e as Error).message}`);
      return [];
    }
  }

  /** A file's first chunk, for the file-aware probe; undefined if unreadable. */
  private async firstChunkText(
    documentId: string | undefined,
  ): Promise<string | undefined> {
    if (!documentId) return undefined;
    try {
      return (await this.chunkService.listChunks(documentId))[0]?.content;
    } catch {
      return undefined;
    }
  }

  /**
   * The familiarity probes (familiarity.util), with the file's text for the
   * file-aware one when there is some; any failure counts as no.
   */
  private async isGeneralKnowledge(
    question: string,
    fileText?: string,
  ): Promise<boolean> {
    try {
      const share = async (prompt: string, read: typeof yesShare) =>
        read(await this.ollama.firstTokenCandidates(prompt));
      const [encyclopedia, generalOnly, fileAware] = await Promise.all([
        share(ENCYCLOPEDIA_PROBE(question), yesShare),
        share(GENERAL_ONLY_PROBE(question), yesShare),
        fileText
          ? share(
              FILE_AWARE_PROBE(
                fileText.slice(0, FILE_AWARE_MAX_CHARS),
                question,
              ),
              bShare,
            )
          : Promise.resolve(NaN),
      ]);
      return isGeneralKnowledge(encyclopedia, generalOnly, fileAware);
    } catch (e) {
      this.logger.warn(`familiarity probe failed: ${(e as Error).message}`);
      return false;
    }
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
  ): Promise<{ attachments: MessageAttachment[]; unreadable: Unreadable[] }> {
    const attachments: MessageAttachment[] = [];
    const unreadable: Unreadable[] = [];
    for (const id of [...new Set(ids)]) {
      try {
        const d = await this.documentService.getDocument(id);
        if (d.conversationId !== conversationId) continue;
        attachments.push({
          documentId: d.id,
          filename: d.filename,
          modality: d.modality,
        });
        if (d.status === 'failed')
          unreadable.push({ filename: d.filename, error: d.error });
      } catch {
        this.logger.warn(
          `attachment ${id} not found; not recorded on the message`,
        );
      }
    }
    return { attachments, unreadable };
  }

  /**
   * Finds where the user's correction belongs: first in the chunks the
   * previous answer cited (what the user is most likely correcting), then in
   * every chunk of `documentIds`. Returns null when there is nothing to propose.
   */
  private async proposeCorrection(
    conversationId: string,
    condensed: Condensed,
    cited: Citation[],
    focusFileIds: string[],
    documentIds: string[],
    sentFiles: SentFile[],
  ): Promise<CorrectionView | null> {
    const edits: CorrectionView['edits'] = [];
    if (condensed.correction) {
      const { wrong, right } = condensed.correction;
      type Candidate = Chunk & {
        filename: string;
        modality: string;
        scope: 'library' | 'conversation';
      };
      // Library items are shared by every chat: their corrections become
      // overrides for this chat only. This chat's attachments are edited.
      const docs = new Map<string, Document | null>();
      const docOf = async (id: string) => {
        if (!docs.has(id))
          docs.set(
            id,
            await this.documentService.getDocument(id).catch(() => null),
          );
        return docs.get(id) ?? null;
      };
      const scopeOf = (d: Document): Candidate['scope'] =>
        d.scope === 'conversation' && d.conversationId === conversationId
          ? 'conversation'
          : 'library';
      const candidates = new Map<string, Candidate>();
      for (const c of cited) {
        if (candidates.has(c.chunkId)) continue;
        const chunk = await this.chunkService
          .getChunk(c.chunkId)
          .catch(() => null);
        const doc = chunk ? await docOf(chunk.documentId) : null;
        if (chunk && doc)
          candidates.set(chunk.id, {
            ...chunk,
            filename: c.filename,
            modality: c.modality,
            scope: scopeOf(doc),
          });
      }
      for (const documentId of documentIds) {
        const doc = await docOf(documentId);
        if (!doc) continue;
        const chunks = await this.chunkService.listChunks(documentId);
        for (const chunk of chunks) {
          if (!candidates.has(chunk.id))
            candidates.set(chunk.id, {
              ...chunk,
              filename: doc.filename,
              modality: doc.modality,
              scope: scopeOf(doc),
            });
        }
      }
      // Each chunk's best match, then only the best of those: a similar line
      // elsewhere is not the one the user meant (a repeated chorus ties, and
      // every tied occurrence in a chunk is one edit with several offsets).
      const found = [...candidates.values()].flatMap((chunk) =>
        locatePhrase(chunk.content, wrong, right).map((m) => ({ ...m, chunk })),
      );
      const byKey = new Map<string, CorrectionView['edits'][number]>();
      for (const { chunk, ...m } of bestMatches(found)) {
        const key = `${chunk.id}:${m.before}`;
        const existing = byKey.get(key);
        if (existing) {
          existing.starts.push(m.start);
          continue;
        }
        const edit: CorrectionView['edits'][number] = {
          chunkId: chunk.id,
          documentId: chunk.documentId,
          filename: chunk.filename,
          modality: chunk.modality,
          startMs: chunk.startMs,
          endMs: chunk.endMs,
          before: m.before,
          after: m.after,
          starts: [m.start],
          scope: chunk.scope,
          context: contextAround(chunk.content, m),
          occurrences: chunk.content.split(m.before).length - 1,
          confident: isStrongMatch(m),
        };
        byKey.set(key, edit);
        edits.push(edit);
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
    afterGeneral = false,
  ): Promise<Condensed> {
    const recent = history.slice(-6);
    const transcript = recent.length
      ? recent
          .map((t, i) => {
            const who =
              t.role === 'user'
                ? 'User'
                : afterGeneral && i === recent.length - 1
                  ? `Assistant ${GENERAL_ANSWER_MARK}`
                  : 'Assistant';
            return `${who}: ${t.content.slice(0, 500)}`;
          })
          .join('\n')
      : '(none)';
    const names = files.map((f) => f.filename);
    const fileList = files.length
      ? files
          .map(
            (f) =>
              `- ${f.filename}${f.withMessage ? ' (sent with the latest message)' : ''}`,
          )
          .join('\n')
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
              refers_to: { type: 'string', enum: [...REFERENTS] },
              corrects_file: { type: 'boolean' },
              wrong: { type: 'string' },
              right: { type: 'string' },
              fact: { type: 'string' },
              query: { type: 'string' },
              file: { type: 'string', enum: [...names, 'none'] },
            },
            required: [
              'route',
              'refers_to',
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
        refersTo: 'new_question',
      };
    }
  }

  /**
   * Hybrid search over everything in scope, plus a search limited to the files
   * the user points at. A small pointed-at item comes whole, in document order
   * (FOCUS_WHOLE_MAX_CHUNKS); larger ones give their FOCUS_TOP_K best chunks.
   *
   * Re-querying: the router's rewrite and the message as typed are both
   * searched when they differ (a rewrite can drop the very word that matches),
   * and fused. The keyword half of each search also looks for the stored,
   * misheard wording of any override the question uses.
   *
   * Reranking: with the reranker on, more candidates are fetched and the
   * cross-encoder scores them against the question as this chat reads them.
   */
  private async search(
    query: string,
    typed: string,
    conversationId: string,
    focusFileIds: string[],
    searchable: Document[],
    overrides: ChunkOverride[],
    /** Documents to leave out of the general search (not the in-scope ones). */
    leaveOut: Set<string> = new Set(),
  ): Promise<{
    hits: SearchHit[];
    focusHits: SearchHit[];
    rerank: Map<string, number> | null;
  }> {
    const queries = [
      query,
      ...(typed.trim().toLowerCase() !== query.trim().toLowerCase()
        ? [typed]
        : []),
    ];
    const embeddings = await Promise.all(
      queries.map((q) => this.ollama.embedQuery(q)),
    );
    const chunkCount = new Map(searchable.map((d) => [d.id, d.chunkCount]));
    const whole = focusFileIds.filter((id) => {
      const n = chunkCount.get(id) ?? 0;
      return n > 0 && n <= FOCUS_WHOLE_MAX_CHUNKS;
    });
    const searchIn = (
      documentIds: string[],
      topK: number,
      i = 0, // which query
    ) =>
      this.chunkService.searchChunks({
        embedding: embeddings[i],
        queryText: expandWithOverrides(queries[i], overrides),
        conversationId,
        topK,
        documentIds,
      });
    const candidates = this.reranker.enabled
      ? Math.max(this.config.rerankCandidates, this.config.topK)
      : this.config.topK;
    const [lists, perFile] = await Promise.all([
      Promise.all(queries.map((_, i) => searchIn([], candidates, i))),
      // One search per in-scope item. A whole item is sized to its chunk
      // count and put back in reading order (chunkIndex), so a summary follows
      // the document; with hnsw.iterative_scan this returns every chunk and
      // keeps each one's similarity for the retrieval panel. A larger item
      // gets its own FOCUS_TOP_K best, so two of them are both represented.
      Promise.all(
        focusFileIds.map((id) =>
          whole.includes(id)
            ? searchIn([id], chunkCount.get(id)!).then((h) =>
                h.sort((x, y) => x.chunk!.chunkIndex - y.chunk!.chunkIndex),
              )
            : searchIn([id], FOCUS_TOP_K),
        ),
      ),
    ]);
    const hits = fuseHitLists(lists).filter(
      (h) => !leaveOut.has(h.chunk!.documentId),
    );
    const focusHits = interleave(perFile);

    // The reranker reads each candidate as this chat would (overrides applied),
    // with the same `File: <name>` line it was embedded with: a chunk that does
    // not name its subject ("Revenue target 7.2 million") is otherwise scored
    // near 0 for a question that does ("the Orchid Line revenue target"), and
    // dropped although vector and keyword search both ranked it first.
    let rerank: Map<string, number> | null = null;
    const focusIds = new Set(focusHits.map((h) => h.chunk!.id));
    const toScore = hits.filter((h) => !focusIds.has(h.chunk!.id));
    if (this.reranker.enabled && toScore.length) {
      const overridesOf = groupByChunk(overrides);
      const scores = await this.reranker.rerank(
        query,
        toScore.map((h) =>
          embeddingInput(
            h.filename,
            applyOverrides(h.chunk!.content, overridesOf.get(h.chunk!.id) ?? [])
              .content,
          ),
        ),
      );
      if (scores)
        rerank = new Map(toScore.map((h, i) => [h.chunk!.id, scores[i]]));
    }
    return { hits, focusHits, rerank };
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

  private retrievalView(v: {
    route: Route;
    inventory: InventoryItem[] | undefined;
    query: string;
    hits: SearchHit[];
    focusIds: Set<string>;
    keptBy: Map<string, KeptBy>;
    rerank: Map<string, number> | null;
    overridden: Set<string>;
    mentions: Mention[];
    prompt: BuiltPrompt;
  }): RetrievalView {
    const nById = new Map(v.prompt.used.map((h) => [h.chunkId, h.n]));
    return {
      route: v.route,
      ...(v.inventory ? { items: v.inventory } : {}),
      mentions: v.mentions,
      query: v.query,
      threshold: this.config.minSimilarity,
      rerankThreshold: v.rerank ? this.config.rerankMinScore : null,
      estimatedPromptTokens: v.prompt.estimatedTokens,
      historyTurns: v.prompt.historyTurns,
      hits: v.hits.map((h) => {
        const c = h.chunk!;
        const n = nById.get(c.id) ?? null;
        const keptBy = v.keptBy.get(c.id) ?? null;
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
          rerankScore: v.rerank?.get(c.id) ?? null,
          tokenCount: c.tokenCount,
          hasFrame: !!c.framePath,
          page: c.page ?? 0,
          n,
          focus: v.focusIds.has(c.id),
          keptBy,
          overridden: v.overridden.has(c.id),
          reason:
            n !== null
              ? 'used'
              : keptBy === null
                ? 'below-threshold'
                : 'over-budget',
        };
      }),
    };
  }
}

/** Overrides by chunk id, oldest first. */
function groupByChunk(
  overrides: ChunkOverride[],
): Map<string, ChunkOverride[]> {
  const out = new Map<string, ChunkOverride[]>();
  for (const o of overrides) {
    const list = out.get(o.chunkId) ?? [];
    list.push(o);
    out.set(o.chunkId, list);
  }
  return out;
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
/** A file sent with the message whose processing failed. */
export interface Unreadable {
  filename: string;
  error: string;
}

/**
 * Files sent with this message that could not be processed have no chunks,
 * so nothing of them reaches the prompt. Without a word about them the model
 * answered a photo that had failed to ingest with "you haven't shared an
 * image yet". It is told the file was sent and could not be read.
 */
export function unreadableInstructions(files: Unreadable[]): string[] {
  return files.map(
    (f) =>
      `The user sent ${f.filename} with this message, but it could not be read` +
      `${f.error ? ` (${f.error})` : ''}. Say so plainly and suggest sending it again; ` +
      'do not answer as if nothing was sent, and do not guess what it shows.',
  );
}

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
    hasFrame: !!c.framePath,
    page: c.page || undefined,
    note: h.note,
    edited: c.edited,
  };
}

/**
 * An answer that wrote no [n] at all: the chunks whose numbers, codes or
 * names it repeats count as cited (the UI shows those), instead of every
 * chunk it was given. If none match, nothing changes and the UI falls back
 * to all of them, as before. An answer that cites anything is left as is.
 */
function supportedWhenUncited(
  citations: Citation[],
  used: NumberedHit[],
  answer: string,
): Citation[] {
  if (citations.some((c) => c.cited)) return citations;
  return citations.map((c) => {
    const hit = used.find((h) => h.n === c.n);
    return hit && answerSupports(answer, hit.content)
      ? { ...c, cited: true }
      : c;
  });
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
    page: h.page ?? 0,
    cited: new RegExp(`\\[${h.n}\\]`).test(answer),
  };
}
