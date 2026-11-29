import {
  Body,
  Controller,
  Logger,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
} from '@nestjs/common';
import {
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { IConversationService } from 'src/app/modules/conversation/domain/interfaces/conversation-service.interface';
import { SendMessageDto } from '../dto/send-message.dto';
import { IChatService } from '../interfaces/chat-service.interface';

@ApiTags('Conversations')
@Controller({ path: 'conversations', version: '1' })
export class ChatController {
  private readonly logger = new Logger(ChatController.name);

  constructor(
    private readonly chatService: IChatService,
    private readonly conversationService: IConversationService,
  ) {}

  /**
   * Sends a message and streams the answer as server-sent events:
   *   correction? -> retrieval -> token* -> done   (or error)
   * If the browser disconnects, generation is aborted.
   */
  @Post(':id/messages')
  @ApiOperation({
    summary: 'Send a message; the answer streams back as server-sent events',
    description:
      'Events: `correction` (proposed transcript edits, optional), `retrieval` (search hits and why each was used), `token` ({ text }), `done` ({ message, usage }), or `error` ({ message }).',
  })
  @ApiOkResponse({ description: 'text/event-stream' })
  @ApiNotFoundResponse()
  @ApiConflictResponse({
    description: 'An attached file is still being processed',
  })
  async send(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SendMessageDto,
    @Res() res: Response,
  ): Promise<void> {
    // 404 / 409 before the stream starts: an attachment still being processed
    // has no chunks yet, so answering now would silently ignore it.
    await this.conversationService.getConversation(id);
    await this.chatService.assertAttachmentsReady(id, body.attachmentIds ?? []);

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    const write = (event: string, data: unknown) =>
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

    const abort = new AbortController();
    let finished = false;
    res.on('close', () => {
      if (!finished) {
        this.logger.log('client disconnected; aborting the answer');
        abort.abort();
      }
    });

    try {
      // After a disconnect, keep draining the answer instead of breaking out:
      // the abort stops generation, and the service still saves the partial
      // answer (breaking out would end the generator before that step).
      for await (const e of this.chatService.answer(
        id,
        body.content,
        abort.signal,
        body.attachmentIds ?? [],
        body.personality ?? 'neutral',
        body.applyCorrections ?? false,
      )) {
        if (!abort.signal.aborted) write(e.event, e.data);
      }
    } catch (err) {
      const message =
        (err as { details?: string }).details ??
        (err as Error).message ??
        'chat failed';
      this.logger.error(`answer failed: ${message}`);
      if (!abort.signal.aborted) write('error', { message });
    } finally {
      finished = true;
      res.end();
    }
  }
}
