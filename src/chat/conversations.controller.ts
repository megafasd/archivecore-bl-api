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
import { DocumentsService } from '../documents/documents.service';
import { RagClient } from '../grpc/rag-client';
import { ChatService, toMessageView } from './chat.service';

@Controller('conversations')
export class ConversationsController {
  private readonly logger = new Logger(ConversationsController.name);

  constructor(
    private readonly rag: RagClient,
    private readonly chat: ChatService,
    private readonly documents: DocumentsService,
  ) {}

  @Post()
  create(@Body() body: { title?: string } = {}) {
    return this.rag.conversations.create({ title: body?.title ?? '' });
  }

  @Get()
  async list() {
    return (await this.rag.conversations.list({})).conversations;
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.rag.conversations.get({ id });
  }

  @Get(':id/messages')
  async messages(@Param('id', ParseUUIDPipe) id: string) {
    const { messages } = await this.rag.conversations.listMessages({ id });
    return messages.map(toMessageView);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    await this.documents.deleteConversation(id);
  }

  @Get(':id/attachments')
  async attachments(@Param('id', ParseUUIDPipe) id: string) {
    await this.rag.conversations.get({ id });
    const { documents } = await this.rag.documents.list({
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
    await this.rag.conversations.get({ id });
    return this.documents.upload(file, {
      scope: 'conversation',
      conversationId: id,
    });
  }

  /**
   * Sends a message and streams the answer as server-sent events:
   *   retrieval -> token* -> done   (or error)
   * POST rather than GET because the message is in the body; the browser reads it with fetch.
   */
  @Post(':id/messages')
  async send(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { content?: string },
    @Res() res: Response,
  ) {
    const content = body?.content?.trim();
    if (!content) throw new BadRequestException('content is required');
    await this.rag.conversations.get({ id }); // 404 before the stream starts

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();

    const abort = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abort.abort();
    });
    const write = (event: string, data: unknown) =>
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

    try {
      for await (const e of this.chat.answer(id, content, abort.signal))
        write(e.event, e.data);
    } catch (e) {
      const message =
        (e as { details?: string; message?: string }).details ??
        (e as Error).message;
      this.logger.error(`chat failed: ${message}`);
      write('error', { message });
    } finally {
      res.end();
    }
  }
}
