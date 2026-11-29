import { Controller, Logger } from '@nestjs/common';
import { EventPattern, Payload, Transport } from '@nestjs/microservices';
import {
  type DocumentDeletedEvent,
  type DocumentProgressEvent,
  EVENTS,
} from 'src/app/common/constants/event.constants';
import { StorageService } from 'src/app/common/services/storage.service';
import { IDocumentProgressService } from '../interfaces/document-progress-service.interface';

/** Redis event subscriptions of the document module. */
@Controller()
export class DocumentEventController {
  private readonly logger = new Logger(DocumentEventController.name);

  constructor(
    private readonly documentProgressService: IDocumentProgressService,
    private readonly storage: StorageService,
  ) {}

  @EventPattern(EVENTS.documentProgress, Transport.REDIS)
  onProgress(@Payload() event: DocumentProgressEvent) {
    this.documentProgressService.emit(event);
  }

  /** Whoever deleted it (a user, or a deleted conversation), its files go too. */
  @EventPattern(EVENTS.documentDeleted, Transport.REDIS)
  async onDeleted(@Payload() event: DocumentDeletedEvent) {
    await this.storage.removeDocument(event.documentId);
    this.logger.log(`removed files of document ${event.documentId}`);
  }
}
