import {
  BadRequestException,
  Body,
  Controller,
  Param,
  ParseUUIDPipe,
  Patch,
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
   * The new text is re-embedded so vector search finds it, and full-text
   * search follows automatically. A "Transcript: low confidence" line is
   * dropped: a person has now checked the text.
   */
  @Patch(':id')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { content?: unknown },
  ) {
    if (typeof body?.content !== 'string')
      throw new BadRequestException('content must be a string');
    const content = body.content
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
