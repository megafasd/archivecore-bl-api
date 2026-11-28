import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Logger,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { ChatClient, ConversationClient, KnowledgeClient } from '@app/common';
import { toMessageView } from '@app/chat';
import { ChatEvent } from '@app/contracts/chat';
import { DocumentsService } from './documents.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isUuidList = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'string' && UUID.test(x));

@Controller('conversations')
export class ConversationsController {
  private readonly logger = new Logger(ConversationsController.name);

  constructor(
    private readonly conversation: ConversationClient,
    private readonly knowledge: KnowledgeClient,
    private readonly chat: ChatClient,
    private readonly documents: DocumentsService,
  ) {}

  @Post()
  create(@Body() body: { title?: string } = {}) {
    return this.conversation.conversations.create({ title: body?.title ?? '' });
  }

  @Get()
  async list() {
    return (await this.conversation.conversations.list({})).conversations;
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.conversation.conversations.get({ id });
  }

  @Get(':id/messages')
  async messages(@Param('id', ParseUUIDPipe) id: string) {
    const { messages } = await this.conversation.conversations.listMessages({
      id,
    });
    return messages.map(toMessageView);
  }

  /** conversation-service publishes conversation.deleted; attachments and their files follow. */
  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    await this.conversation.conversations.delete({ id });
  }

  @Get(':id/attachments')
  async attachments(@Param('id', ParseUUIDPipe) id: string) {
    await this.conversation.conversations.get({ id });
    const { documents } = await this.knowledge.documents.list({
      scope: 'conversation',
      conversationId: id,
    });
    return documents;
  }

  /** Same pipeline as the library, but only searchable inside this conversation. */
  @Post(':id/attachments')
  @UseInterceptors(FileInterceptor('file'))
  async attach(
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    await this.conversation.conversations.get({ id });
    return this.documents.upload(file, {
      scope: 'conversation',
      conversationId: id,
    });
  }

  /**
   * Sends a message and streams the answer as server-sent events:
   *   retrieval -> token* -> done   (or error)
   * The answer comes from chat-service as a gRPC server stream; each message is
   * relayed as one SSE event. If the browser disconnects, unsubscribing cancels
   * the gRPC call, which aborts generation in chat-service.
   */
  @Post(':id/messages')
  async send(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { content?: string; attachmentIds?: unknown },
    @Res() res: Response,
  ) {
    const content = body?.content?.trim();
    if (!content) throw new BadRequestException('content is required');
    const attachmentIds: unknown = body?.attachmentIds ?? [];
    if (!isUuidList(attachmentIds))
      throw new BadRequestException('attachmentIds must be an array of UUIDs');
    await this.conversation.conversations.get({ id }); // 404 before the stream starts

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    const write = (event: string, data: string) =>
      res.write(`event: ${event}\ndata: ${data}\n\n`);

    const subscription = this.chat.chat
      .answer({ conversationId: id, content, attachmentIds })
      .subscribe({
        next: (e: ChatEvent) => {
          if (e.retrievalJson) write('retrieval', e.retrievalJson);
          else if (e.correctionJson) write('correction', e.correctionJson);
          else if (e.token) write('token', JSON.stringify({ text: e.token }));
          else if (e.doneJson) write('done', e.doneJson);
          else if (e.error)
            write('error', JSON.stringify({ message: e.error }));
        },
        error: (err: { details?: string; message?: string }) => {
          const message = err.details ?? err.message ?? 'chat-service failed';
          this.logger.error(`chat stream failed: ${message}`);
          write('error', JSON.stringify({ message }));
          res.end();
        },
        complete: () => res.end(),
      });
    res.on('close', () => {
      if (!subscription.closed) {
        this.logger.log('client disconnected; cancelling the answer');
        subscription.unsubscribe();
      }
    });
  }
}
