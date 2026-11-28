import { Injectable } from '@nestjs/common';
import { filter, Observable, Subject } from 'rxjs';
import type { DocumentProgressEvent } from '@app/common';

/**
 * Fan-out of document.progress events (from ingestion-worker, via Redis) to the
 * SSE connections of this gateway instance.
 */
@Injectable()
export class ProgressService {
  private readonly events = new Subject<DocumentProgressEvent>();

  emit(event: DocumentProgressEvent) {
    this.events.next(event);
  }

  forDocument(documentId: string): Observable<DocumentProgressEvent> {
    return this.events.pipe(filter((e) => e.documentId === documentId));
  }
}
