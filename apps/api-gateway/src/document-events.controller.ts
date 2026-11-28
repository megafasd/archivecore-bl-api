import { Controller, Logger } from '@nestjs/common';
import { EventPattern, Payload, Transport } from '@nestjs/microservices';
import { EVENTS, StorageService } from '@app/common';
import type { DocumentDeletedEvent, DocumentProgressEvent } from '@app/common';
import { ProgressService } from './progress.service';

/** Redis event subscriptions of the gateway. */
@Controller()
export class DocumentEventsController {
  private readonly logger = new Logger(DocumentEventsController.name);

  constructor(
    private readonly progress: ProgressService,
    private readonly storage: StorageService,
  ) {}

  @EventPattern(EVENTS.documentProgress, Transport.REDIS)
  onProgress(@Payload() event: DocumentProgressEvent) {
    this.progress.emit(event);
  }

  /** Whoever deleted it (a user, or a deleted conversation), its files go too. */
  @EventPattern(EVENTS.documentDeleted, Transport.REDIS)
  async onDeleted(@Payload() event: DocumentDeletedEvent) {
    await this.storage.removeDocument(event.documentId);
    this.logger.log(`removed files of document ${event.documentId}`);
  }
}
