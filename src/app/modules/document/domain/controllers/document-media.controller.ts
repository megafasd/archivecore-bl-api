import { Controller, Get, Param, ParseUUIDPipe, Res } from '@nestjs/common';
import { ApiNotFoundResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { StorageService } from 'src/app/common/services/storage.service';
import { IDocumentService } from '../interfaces/document-service.interface';

/** Serves stored files. Express's sendFile handles Range requests, so audio and video can seek. */
@ApiTags('Media')
@Controller({ path: 'media', version: '1' })
export class DocumentMediaController {
  constructor(
    private readonly documentService: IDocumentService,
    private readonly storage: StorageService,
  ) {}

  @Get(':id')
  @ApiOperation({
    summary: "A document's original file",
    description: 'Supports Range requests.',
  })
  @ApiNotFoundResponse()
  async media(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const doc = await this.documentService.getDocument(id);
    res.sendFile(this.storage.sourcePath(doc.id, doc.filename), {
      headers: {
        'Content-Type': doc.mime || 'application/octet-stream',
        'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(doc.filename)}`,
      },
    });
  }
}
