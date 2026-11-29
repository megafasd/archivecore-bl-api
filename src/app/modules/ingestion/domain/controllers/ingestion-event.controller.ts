import { Controller } from '@nestjs/common';
import { EventPattern, Payload, Transport } from '@nestjs/microservices';
import {
  type DocumentDeletedEvent,
  EVENTS,
} from 'src/app/common/constants/event.constants';
import { IIngestionPipelineService } from '../interfaces/ingestion-pipeline-service.interface';

@Controller()
export class IngestionEventController {
  constructor(
    private readonly ingestionPipelineService: IIngestionPipelineService,
  ) {}

  /** A document deleted while queued or processing must not get chunks written. */
  @EventPattern(EVENTS.documentDeleted, Transport.REDIS)
  onDeleted(@Payload() event: DocumentDeletedEvent) {
    this.ingestionPipelineService.cancel(event.documentId);
  }
}
