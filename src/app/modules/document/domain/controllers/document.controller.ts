import {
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
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnsupportedMediaTypeResponse,
} from '@nestjs/swagger';
import { concat, from, map, Observable, takeWhile } from 'rxjs';
import { Document } from 'src/app/common-proto/messages/domain_knowledge/document/document_entities';
import type { DocumentProgressEvent } from 'src/app/common/constants/event.constants';
import { IChunkService } from 'src/app/modules/chunk/domain/interfaces/chunk-service.interface';
import {
  ChunkView,
  toChunkView,
} from 'src/app/modules/chunk/domain/utils/chunk-view.util';
import { DocumentProgressEventDto } from '../dto/document-progress-event.dto';
import { ListDocumentsQueryDto } from '../dto/list-documents-query.dto';
import { UpdateDocumentNoteDto } from '../dto/update-document-note.dto';
import { UploadDocumentDto } from '../dto/upload-document.dto';
import { IDocumentProgressService } from '../interfaces/document-progress-service.interface';
import { IDocumentService } from '../interfaces/document-service.interface';
import { IDocumentUploadService } from '../interfaces/document-upload-service.interface';

@ApiTags('Documents')
@Controller({ path: 'documents', version: '1' })
export class DocumentController {
  constructor(
    private readonly documentService: IDocumentService,
    private readonly documentUploadService: IDocumentUploadService,
    private readonly documentProgressService: IDocumentProgressService,
    private readonly chunkService: IChunkService,
  ) {}

  @Post()
  @UseInterceptors(FileInterceptor('file'))
  @ApiOperation({
    summary: 'Upload a file to the library',
    description:
      'Returns at once with status "queued"; follow GET /documents/:id/events for progress.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: UploadDocumentDto })
  @ApiBadRequestResponse({ description: 'No file, or the file is empty' })
  @ApiUnsupportedMediaTypeResponse()
  upload(@UploadedFile() file: Express.Multer.File): Promise<Document> {
    return this.documentUploadService.upload(file, { scope: 'library' });
  }

  @Get()
  @ApiOperation({ summary: 'List documents, newest first' })
  list(@Query() query: ListDocumentsQueryDto): Promise<Document[]> {
    return this.documentService.listDocuments({ scope: query.scope });
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a document' })
  @ApiNotFoundResponse()
  get(@Param('id', ParseUUIDPipe) id: string): Promise<Document> {
    return this.documentService.getDocument(id);
  }

  @Get(':id/chunks')
  @ApiOperation({ summary: "A document's chunks, in order" })
  async chunks(@Param('id', ParseUUIDPipe) id: string): Promise<ChunkView[]> {
    return (await this.chunkService.listChunks(id)).map(toChunkView);
  }

  @Patch(':id')
  @ApiOperation({
    summary: "Set the user's note about the file",
    description: 'Shown to the chat model with the file. Empty clears it.',
  })
  @ApiNotFoundResponse()
  updateNote(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateDocumentNoteDto,
  ): Promise<Document> {
    return this.documentService.updateDocumentNote(id, body.note);
  }

  @Post(':id/reindex')
  @ApiOperation({
    summary: 'Run ingestion again on a stored document',
    description:
      'Picks up pipeline changes (PDF page numbers, OCR of scanned pages, file names in embeddings). The document is unavailable to search until it is ready again; its chunks are then replaced.',
  })
  @ApiNotFoundResponse()
  @ApiConflictResponse({ description: 'The document is still being processed' })
  reindex(@Param('id', ParseUUIDPipe) id: string): Promise<Document> {
    return this.documentUploadService.reindex(id);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Delete a document',
    description: 'Its chunks, stored files and any running ingestion go too.',
  })
  @ApiNoContentResponse()
  @ApiNotFoundResponse()
  async remove(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.documentService.deleteDocument(id);
  }

  @Sse(':id/events')
  @ApiOperation({
    summary: 'Ingestion progress (server-sent events)',
    description:
      'Event "status": the current status first, then every stage change until ready or failed.',
  })
  @ApiOkResponse({ type: DocumentProgressEventDto })
  progress(@Param('id', ParseUUIDPipe) id: string): Observable<MessageEvent> {
    const current = from(
      this.documentService.getDocument(id).then((d): DocumentProgressEvent => ({
        documentId: d.id,
        status: d.status,
        error: d.error,
      })),
    );
    return concat(current, this.documentProgressService.forDocument(id)).pipe(
      takeWhile((e) => e.status !== 'ready' && e.status !== 'failed', true),
      map((e) => ({ type: 'status', data: e })),
    );
  }
}
