import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  MessageEvent,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Sse,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { concat, from, map, Observable, takeWhile } from 'rxjs';
import { KnowledgeClient } from '@app/common';
import type { DocumentProgressEvent } from '@app/common';
import { Chunk } from '@app/contracts/knowledge';
import { DocumentsService } from './documents.service';
import { ProgressService } from './progress.service';

/** Chunk as sent to the browser: the on-disk frame path becomes a URL. */
export function toChunkView(c: Chunk) {
  const { framePath, ...rest } = c;
  return { ...rest, frameUrl: framePath ? `/frames/${c.id}` : null };
}

@Controller('documents')
export class DocumentsController {
  constructor(
    private readonly knowledge: KnowledgeClient,
    private readonly documents: DocumentsService,
    private readonly progressEvents: ProgressService,
  ) {}

  @Post()
  @UseInterceptors(FileInterceptor('file'))
  upload(@UploadedFile() file: Express.Multer.File) {
    return this.documents.upload(file, { scope: 'library' });
  }

  @Get()
  async list(@Query('scope') scope = 'library') {
    const { documents } = await this.knowledge.documents.list({
      scope,
      conversationId: '',
    });
    return documents;
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.knowledge.documents.get({ id });
  }

  @Get(':id/chunks')
  async chunks(@Param('id', ParseUUIDPipe) id: string) {
    const { chunks } = await this.knowledge.chunks.listByDocument({ id });
    return chunks.map(toChunkView);
  }

  /** Sets the user's note about the file (artist, speaker, a correction). Empty clears it. */
  @Patch(':id')
  updateNote(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { note?: unknown },
  ) {
    if (typeof body?.note !== 'string')
      throw new BadRequestException('note must be a string');
    return this.knowledge.documents.updateNote({ id, note: body.note });
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    await this.documents.delete(id);
  }

  /** Server-sent events: the current status first, then every stage change until ready or failed. */
  @Sse(':id/events')
  progress(@Param('id', ParseUUIDPipe) id: string): Observable<MessageEvent> {
    const current = from(
      this.knowledge.documents.get({ id }).then((d): DocumentProgressEvent => ({
        documentId: d.id,
        status: d.status,
        error: d.error,
      })),
    );
    return concat(current, this.progressEvents.forDocument(id)).pipe(
      takeWhile((e) => e.status !== 'ready' && e.status !== 'failed', true),
      map((e) => ({ type: 'status', data: e })),
    );
  }
}
