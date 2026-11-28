import {
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { KnowledgeClient, StorageService } from '@app/common';

/** Serves stored files. Express's sendFile handles Range requests, so audio and video can seek. */
@Controller()
export class MediaController {
  constructor(
    private readonly knowledge: KnowledgeClient,
    private readonly storage: StorageService,
  ) {}

  @Get('media/:id')
  async media(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const doc = await this.knowledge.documents.get({ id });
    res.sendFile(this.storage.sourcePath(doc.id, doc.filename), {
      headers: {
        'Content-Type': doc.mime || 'application/octet-stream',
        'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(doc.filename)}`,
      },
    });
  }

  @Get('frames/:chunkId')
  async frame(
    @Param('chunkId', ParseUUIDPipe) chunkId: string,
    @Res() res: Response,
  ) {
    const chunk = await this.knowledge.chunks.get({ id: chunkId });
    if (!chunk.framePath) throw new NotFoundException('chunk has no keyframe');
    res.sendFile(this.storage.fromRelative(chunk.framePath), {
      headers: { 'Cache-Control': 'public, max-age=86400, immutable' },
    });
  }
}
