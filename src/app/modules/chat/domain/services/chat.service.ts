import { Inject, Injectable, Logger } from '@nestjs/common';
import { readFile } from 'node:fs/promises';
import {
  Chunk,
  SearchHit,
} from 'src/app/common-proto/messages/domain_knowledge/chunk/chunk_entities';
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
  contextAround,
  locatePhrase,
} from '../utils/correction.util';
import {
  Condensed,
  FOCUS_TOP_K,
  mergeWithFocus,
  parseCondensed,
  recentSentFiles,
  SentFile,
} from '../utils/focus.util';
import {
  buildPrompt,
  ContextHit,
  HistoryTurn,
  NumberedHit,
} from '../utils/prompt-builder.util';
import {
  Citation,
  CorrectionView,
  MessageAttachment,
  RetrievalView,
  toMessageView,
} from '../utils/views.util';

export const SYSTEM_PROMPT = `You are the assistant in a demo of retrieval-augmented generation (RAG).
Some questions arrive with numbered excerpts retrieved from the user's uploaded text, audio and video files.
- If the excerpts answer the question, answer from them and cite each fact inline with its number, like [1] or [2][3].
- If they are irrelevant or there are none, answer from general knowledge and do not mention the excerpts.
  If general knowledge cannot answer it (for example, a private name or code), say briefly that you don't know.
- Only cite numbers that appear in the current message's excerpts. With no excerpts, use no brackets at all.
- Audio and video excerpts are transcripts and visual descriptions with timestamps; mention the timestamp when it helps.
- Those transcripts are automatic and can contain mishearings, especially in songs and noisy audio. A "Transcript: low confidence" line marks passages that are more likely wrong.
- When the user corrects a transcript or states a fact about a file (artist, title, speaker, what a line says), accept it and reason from it even if an excerpt disagrees; say the transcript appears to have misheard it. Never insist on the excerpt over the user.
- A "Note from the user" under an excerpt header is authoritative for that file, and so is an excerpt marked as corrected by the user.
- When the message names the file the question is about, "this file", "the song" and so on mean that file: answer from its excerpts.
- Never carry details from one file over to another. State facts about a file only if they come from its excerpts, its note, or the user's messages.
- Attached images are keyframes of the video excerpts, in excerpt order; read them for details the text may miss.
- Delivery: and Tone: lines are rough automatic hints about how a passage was said and the feeling its words express. Mention them for questions about manner or mood, but do not build interpretations on them.
Answer in Markdown, concisely.`;

const CONDENSE_PROMPT = `Rewrite the user's latest message as one standalone search query that can be understood without the conversation.
Resolve pronouns and references using the conversation. Keep names, numbers and key terms.
Also say which of the files the user recently sent the latest message is about, or "none".
Choose a file only when the message refers to it ("this file", "the song", "it", or its content), not just because it was sent earlier.
If the latest message corrects what a file says (for example a misheard lyric or word), set "corrects_file" to true, "right" to the user's corrected wording and "wrong" to the wrong words as the assistant or the transcript had them; use a few words of context on both so the phrase is unique (for example "top of my mind" and "top of my lip"). Otherwise set "corrects_file" to false and leave both empty.
If the latest message states a fact about a file (artist, title, speaker, date), set "fact" to a short "Label: value" note using the user's words, such as "Artist: <name>". Otherwise leave it empty.
Reply as JSON: {"corrects_file": true or false, "wrong": "...", "right": "...", "fact": "...", "query": "...", "file": "<file name>" or "none"}.`;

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

    // 1. A follow-up like "and what about the second one?" is useless as a search query.
    //    The same call says which recently sent file, if any, the message is about.
    const sentFiles = recentSentFiles(past.map(toMessageView));
    const condensed: Condensed = history.length
      ? await this.condense(history, text, sentFiles)
      : { query: text, fileId: null, correction: null, fact: null };
    const query = condensed.query;

    // Files the user points at: sent with this message, or named by the follow-up.
    const focusFileIds = [
      ...new Set([
        ...attachments.map((a) => a.documentId),
        ...(condensed.fileId ? [condensed.fileId] : []),
      ]),
    ];

    // 2-3. Embed the query and run hybrid search over the library and this chat's attachments,
    //      plus a search limited to the files the user points at.
    const embedding = await this.ollama.embedQuery(query);
    const [{ hits }, focus] = await Promise.all([
      this.chunkService
        .searchChunks({
          embedding,
          queryText: query,
          conversationId,
          topK: this.config.topK,
          documentIds: [],
        })
        .then((hits) => ({ hits })),
      focusFileIds.length
        ? this.chunkService
            .searchChunks({
              embedding,
              queryText: query,
              conversationId,
              topK: FOCUS_TOP_K,
              documentIds: focusFileIds,
            })
            .then((hits) => ({ hits }))
        : Promise.resolve({ hits: [] as SearchHit[] }),
    ]);

    // 4. Only use uploads when they are relevant: chunks of a file the user points at
    //    always qualify (similarity cannot tell "summarize this file" from an
    //    unrelated question); everything else must clear the similarity cutoff.
    const merged = mergeWithFocus(hits, focus.hits, this.config.minSimilarity);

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
      system: SYSTEM_PROMPT,
      history,
      hits: await this.withKeyframes(
        merged.relevant.map((h) => ({
          ...toContextHit(h),
          focus: merged.focusIds.has(h.chunk!.id),
        })),
      ),
      question: text,
      budgetTokens: this.config.numCtx - this.config.answerReserveTokens,
      tokensPerImage: this.config.imageTokens,
      count: countTokens,
    });

    yield {
      event: 'retrieval',
      data: this.retrievalView(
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
    });

    yield {
      event: 'done',
      data: {
        message: toMessageView(saved),
        usage: { ...usage, estimatedPromptTokens: prompt.estimatedTokens },
      },
    };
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
    const transcript = history
      .slice(-6)
      .map(
        (t) =>
          `${t.role === 'user' ? 'User' : 'Assistant'}: ${t.content.slice(0, 500)}`,
      )
      .join('\n');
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
          format: {
            type: 'object',
            properties: {
              corrects_file: { type: 'boolean' },
              wrong: { type: 'string' },
              right: { type: 'string' },
              fact: { type: 'string' },
              query: { type: 'string' },
              file: { type: 'string', enum: [...names, 'none'] },
            },
            required: [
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
      return { query: latest, fileId: null, correction: null, fact: null };
    }
  }

  private retrievalView(
    query: string,
    hits: SearchHit[],
    focusIds: Set<string>,
    used: NumberedHit[],
    prompt: { estimatedTokens: number; historyTurns: number },
  ): RetrievalView {
    const nById = new Map(used.map((h) => [h.chunkId, h.n]));
    return {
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
      `Correction from the user: ${what}. Treat the corrected wording as right, even where an excerpt or an earlier answer says otherwise, and say the transcript misheard it.`,
    );
  }
  if (c.fact) {
    lines.push(`The user states: "${c.fact}". Treat it as true for that file.`);
  }
  return lines;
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
