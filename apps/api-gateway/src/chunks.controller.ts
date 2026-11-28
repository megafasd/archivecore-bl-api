import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { OllamaService } from '@app/ai';
import { countTokens, KnowledgeClient } from '@app/common';
import { LOW_CONFIDENCE_LINE } from '@app/ingestion';
import { toChunkView } from './documents.controller';

/** Generous upper bound: a chunk is ~400 tokens, a correction may add a little. */
const MAX_CONTENT_LENGTH = 8000;

@Controller('chunks')
export class ChunksController {
  constructor(
    private readonly knowledge: KnowledgeClient,
    private readonly ollama: OllamaService,
  ) {}

  /**
   * Replaces a chunk's text with the user's correction, e.g. a misheard lyric.
   * Used by the chunk inspector and the source viewer.
   */
  @Patch(':id')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { content?: unknown },
  ) {
    if (typeof body?.content !== 'string')
      throw new BadRequestException('content must be a string');
    return this.save(id, body.content);
  }

  /**
   * Applies a correction confirmed in chat: replaces every occurrence of
   * `before` in the chunk's current text with `after`. 409 if `before` is no
   * longer there (the chunk changed since the correction was proposed).
   */
  @Post(':id/replace')
  async replace(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { before?: unknown; after?: unknown },
  ) {
    const { before, after } = body ?? {};
    if (typeof before !== 'string' || typeof after !== 'string' || !before)
      throw new BadRequestException('before and after must be strings');
    const chunk = await this.knowledge.chunks.get({ id });
    if (!chunk.content.includes(before))
      throw new ConflictException(
        'This text is no longer in the chunk; it may have been corrected already.',
      );
    return this.save(id, chunk.content.split(before).join(after));
  }

  /**
   * Re-embeds and stores corrected text, so vector search finds it; full-text
   * search follows automatically. A "Transcript: low confidence" line is
   * dropped: a person has now checked the text.
   */
  private async save(id: string, raw: string) {
    const content = raw
      .split('\n')
      .filter((line) => line.trim() !== LOW_CONFIDENCE_LINE)
      .join('\n')
      .trim();
    if (!content) throw new BadRequestException('content must not be empty');
    if (content.length > MAX_CONTENT_LENGTH)
      throw new BadRequestException(
        `content is longer than ${MAX_CONTENT_LENGTH} characters`,
      );

    const [embedding] = await this.ollama.embedDocuments([content]);
    const chunk = await this.knowledge.chunks.updateContent({
      id,
      content,
      tokenCount: countTokens(content),
      embedding,
    });
    return toChunkView(chunk);
  }
}
