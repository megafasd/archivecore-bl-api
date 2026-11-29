import { Injectable } from '@nestjs/common';
import { filter, Observable, Subject } from 'rxjs';
import type { DocumentProgressEvent } from 'src/app/common/constants/event.constants';
import { IDocumentProgressService } from '../interfaces/document-progress-service.interface';

/**
 * Fan-out of document.progress events (from the ingestion module, via Redis)
 * to the SSE connections of this instance.
 */
@Injectable()
export class DocumentProgressService extends IDocumentProgressService {
  private readonly events = new Subject<DocumentProgressEvent>();

  emit(event: DocumentProgressEvent) {
    this.events.next(event);
  }

  forDocument(documentId: string): Observable<DocumentProgressEvent> {
    return this.events.pipe(filter((e) => e.documentId === documentId));
  }
}
