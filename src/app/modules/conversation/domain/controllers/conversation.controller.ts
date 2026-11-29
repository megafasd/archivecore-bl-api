import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConsumes,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiTags,
  ApiUnsupportedMediaTypeResponse,
} from '@nestjs/swagger';
import { Conversation } from 'src/app/common-proto/messages/domain_conversation/conversation/conversation_entities';
import { Document } from 'src/app/common-proto/messages/domain_knowledge/document/document_entities';
import {
  MessageView,
  toMessageView,
} from 'src/app/modules/chat/domain/utils/views.util';
import { UploadDocumentDto } from 'src/app/modules/document/domain/dto/upload-document.dto';
import { IDocumentService } from 'src/app/modules/document/domain/interfaces/document-service.interface';
import { IDocumentUploadService } from 'src/app/modules/document/domain/interfaces/document-upload-service.interface';
import { CreateConversationDto } from '../dto/create-conversation.dto';
import { IConversationService } from '../interfaces/conversation-service.interface';
import { IMessageService } from '../interfaces/message-service.interface';

/** Chats, their history and their attachments. Sending a message lives in the chat module. */
@ApiTags('Conversations')
@Controller({ path: 'conversations', version: '1' })
export class ConversationController {
  constructor(
    private readonly conversationService: IConversationService,
    private readonly messageService: IMessageService,
    private readonly documentService: IDocumentService,
    private readonly documentUploadService: IDocumentUploadService,
  ) {}

  @Post()
  @ApiOperation({ summary: 'Start a conversation' })
  create(@Body() body: CreateConversationDto): Promise<Conversation> {
    return this.conversationService.createConversation(body?.title ?? '');
  }

  @Get()
  @ApiOperation({ summary: 'List conversations, newest first' })
  list(): Promise<Conversation[]> {
    return this.conversationService.listConversations();
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a conversation' })
  @ApiNotFoundResponse()
  get(@Param('id', ParseUUIDPipe) id: string): Promise<Conversation> {
    return this.conversationService.getConversation(id);
  }

  @Get(':id/messages')
  @ApiOperation({ summary: 'Message history, oldest first, with citations' })
  @ApiNotFoundResponse()
  async messages(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<MessageView[]> {
    return (await this.messageService.listMessages(id)).map(toMessageView);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Delete a conversation',
    description: 'Its messages, attachments and their files go too.',
  })
  @ApiNoContentResponse()
  @ApiNotFoundResponse()
  async remove(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.conversationService.deleteConversation(id);
  }

  @Get(':id/attachments')
  @ApiOperation({ summary: 'Files attached to this conversation' })
  @ApiNotFoundResponse()
  async attachments(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<Document[]> {
    await this.conversationService.getConversation(id);
    return this.documentService.listDocuments({
      scope: 'conversation',
      conversationId: id,
    });
  }

  @Post(':id/attachments')
  @UseInterceptors(FileInterceptor('file'))
  @ApiOperation({
    summary: 'Attach a file',
    description:
      'Same pipeline as the library, but only searchable inside this conversation.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: UploadDocumentDto })
  @ApiNotFoundResponse()
  @ApiBadRequestResponse({ description: 'No file, or the file is empty' })
  @ApiUnsupportedMediaTypeResponse()
  async attach(
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: Express.Multer.File,
  ): Promise<Document> {
    await this.conversationService.getConversation(id);
    return this.documentUploadService.upload(file, {
      scope: 'conversation',
      conversationId: id,
    });
  }
}
