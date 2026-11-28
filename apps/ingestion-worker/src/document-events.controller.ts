import { Controller } from '@nestjs/common';
import { EventPattern, Payload, Transport } from '@nestjs/microservices';
import { EVENTS } from '@app/common';
import type { DocumentDeletedEvent } from '@app/common';
import { IngestionPipeline } from './ingestion.pipeline';

@Controller()
export class DocumentEventsController {
  constructor(private readonly pipeline: IngestionPipeline) {}

  /** A document deleted while queued or processing must not get chunks written. */
  @EventPattern(EVENTS.documentDeleted, Transport.REDIS)
  onDeleted(@Payload() event: DocumentDeletedEvent) {
    this.pipeline.cancel(event.documentId);
  }
}
