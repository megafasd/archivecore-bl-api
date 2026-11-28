import { Injectable } from '@nestjs/common';
import { filter, Observable, Subject } from 'rxjs';

export interface IngestionEvent {
  documentId: string;
  status: string;
  /** 0..1 within the current stage, when known. */
  progress?: number;
  message?: string;
  error?: string;
}

/** In-process pub/sub of pipeline progress, consumed by the SSE endpoint. */
@Injectable()
export class IngestionEvents {
  private readonly events = new Subject<IngestionEvent>();

  emit(event: IngestionEvent) {
    this.events.next(event);
  }

  forDocument(documentId: string): Observable<IngestionEvent> {
    return this.events.pipe(filter((e) => e.documentId === documentId));
  }
}
