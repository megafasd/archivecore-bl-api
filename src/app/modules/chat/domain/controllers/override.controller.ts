import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import {
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { ChunkOverride } from 'src/app/common-proto/messages/domain_knowledge/chunk/chunk_entities';
import { IChunkService } from 'src/app/modules/chunk/domain/interfaces/chunk-service.interface';
import { IConversationService } from 'src/app/modules/conversation/domain/interfaces/conversation-service.interface';
import { IDocumentService } from 'src/app/modules/document/domain/interfaces/document-service.interface';
import { CreateOverrideDto } from '../dto/create-override.dto';

/**
 * Per-conversation corrections of library chunks ("in-context overrides"):
 * applied to the excerpt text when this conversation's prompt is built, so a
 * correction in one chat never changes what other chats see. Created by the
 * confirm card (Developer mode) or automatically (Normal mode); removed by Undo.
 */
@ApiTags('Conversations')
@Controller({ path: 'conversations', version: '1' })
export class OverrideController {
  constructor(
    private readonly conversationService: IConversationService,
    private readonly documentService: IDocumentService,
    private readonly chunkService: IChunkService,
  ) {}

  @Get(':id/overrides')
  @ApiOperation({ summary: "List this conversation's chunk overrides" })
  @ApiNotFoundResponse()
  async list(@Param('id', ParseUUIDPipe) id: string): Promise<ChunkOverride[]> {
    await this.conversationService.getConversation(id);
    return this.chunkService.listOverrides(id);
  }

  @Post(':id/overrides')
  @ApiOperation({
    summary: 'Read a correction into a chunk, in this conversation only',
  })
  @ApiNotFoundResponse({
    description: 'No such conversation, or the chunk is not visible to it',
  })
  @ApiConflictResponse({
    description: '`before` does not occur in the chunk (as stored)',
  })
  async create(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CreateOverrideDto,
  ): Promise<ChunkOverride> {
    await this.conversationService.getConversation(id);
    // Only chunks this conversation can search: the library and its own attachments.
    const chunk = await this.chunkService.getChunk(body.chunkId);
    const doc = await this.documentService.getDocument(chunk.documentId);
    if (doc.scope !== 'library' && doc.conversationId !== id)
      throw new NotFoundException(`chunk ${body.chunkId} not found`);
    return this.chunkService.createOverride(
      id,
      body.chunkId,
      body.before,
      body.after,
    );
  }

  @Delete(':id/overrides/:overrideId')
  @HttpCode(204)
  @ApiOperation({ summary: 'Remove a chunk override (Undo)' })
  @ApiNotFoundResponse()
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('overrideId', ParseUUIDPipe) overrideId: string,
  ): Promise<void> {
    await this.chunkService.deleteOverride(id, overrideId);
  }
}
