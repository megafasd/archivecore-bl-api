import {
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Res,
} from '@nestjs/common';
import { ApiNotFoundResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { StorageService } from 'src/app/common/services/storage.service';
import { IChunkService } from '../interfaces/chunk-service.interface';

@ApiTags('Media')
@Controller({ path: 'frames', version: '1' })
export class ChunkFrameController {
  constructor(
    private readonly chunkService: IChunkService,
    private readonly storage: StorageService,
  ) {}

  @Get(':chunkId')
  @ApiOperation({ summary: "A video chunk's keyframe (JPEG)" })
  @ApiNotFoundResponse({ description: 'No such chunk, or it has no keyframe' })
  async frame(
    @Param('chunkId', ParseUUIDPipe) chunkId: string,
    @Res() res: Response,
  ) {
    const chunk = await this.chunkService.getChunk(chunkId);
    if (!chunk.framePath) throw new NotFoundException('chunk has no keyframe');
    res.sendFile(this.storage.fromRelative(chunk.framePath), {
      headers: { 'Cache-Control': 'public, max-age=86400, immutable' },
    });
  }
}
