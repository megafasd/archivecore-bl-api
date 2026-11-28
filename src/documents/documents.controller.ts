import {
  Controller,
  Delete,
  Get,
  HttpCode,
  MessageEvent,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Sse,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { concat, from, map, Observable, takeWhile } from 'rxjs';
import { Chunk } from '../generated/rag';
import { RagClient } from '../grpc/rag-client';
import { IngestionEvent, IngestionEvents } from '../ingestion/ingestion-events';
import { DocumentsService } from './documents.service';

/** Chunk as sent to the browser: the on-disk frame path becomes a URL. */
export function toChunkView(c: Chunk) {
  const { framePath, ...rest } = c;
  return { ...rest, frameUrl: framePath ? `/frames/${c.id}` : null };
}

@Controller('documents')
export class DocumentsController {
  constructor(
    private readonly rag: RagClient,
    private readonly documents: DocumentsService,
    private readonly events: IngestionEvents,
  ) {}

  @Post()
  @UseInterceptors(FileInterceptor('file'))
  upload(@UploadedFile() file: Express.Multer.File) {
    return this.documents.upload(file, { scope: 'library' });
  }

  @Get()
  async list(@Query('scope') scope = 'library') {
    const { documents } = await this.rag.documents.list({
      scope,
      conversationId: '',
    });
    return documents;
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.rag.documents.get({ id });
  }

  @Get(':id/chunks')
  async chunks(@Param('id', ParseUUIDPipe) id: string) {
    const { chunks } = await this.rag.chunks.listByDocument({ id });
    return chunks.map(toChunkView);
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
      this.rag.documents.get({ id }).then((d): IngestionEvent => ({
        documentId: d.id,
        status: d.status,
        error: d.error,
      })),
    );
    return concat(current, this.events.forDocument(id)).pipe(
      takeWhile((e) => e.status !== 'ready' && e.status !== 'failed', true),
      map((e) => ({ type: 'status', data: e })),
    );
  }
}
