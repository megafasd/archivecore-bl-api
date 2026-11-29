import {
  Body,
  Controller,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import {
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { ReplaceChunkTextDto } from '../dto/replace-chunk-text.dto';
import { UpdateChunkDto } from '../dto/update-chunk.dto';
import { IChunkService } from '../interfaces/chunk-service.interface';
import { ChunkView, toChunkView } from '../utils/chunk-view.util';

@ApiTags('Chunks')
@Controller({ path: 'chunks', version: '1' })
export class ChunkController {
  constructor(private readonly chunkService: IChunkService) {}

  @Patch(':id')
  @ApiOperation({
    summary: "Replace a chunk's text with the user's correction",
    description: 'Used by the chunk inspector and the source viewer.',
  })
  @ApiNotFoundResponse()
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateChunkDto,
  ): Promise<ChunkView> {
    return toChunkView(await this.chunkService.correctChunk(id, body.content));
  }

  @Post(':id/replace')
  @ApiOperation({
    summary: 'Apply a correction confirmed in chat',
    description:
      'Replaces every occurrence of `before` in the current text with `after`.',
  })
  @ApiNotFoundResponse()
  @ApiConflictResponse({ description: '`before` is no longer in the chunk' })
  async replace(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ReplaceChunkTextDto,
  ): Promise<ChunkView> {
    return toChunkView(
      await this.chunkService.replaceInChunk(id, body.before, body.after),
    );
  }
}
