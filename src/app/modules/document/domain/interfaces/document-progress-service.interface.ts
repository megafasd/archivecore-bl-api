import { Observable } from 'rxjs';
import type { DocumentProgressEvent } from 'src/app/common/constants/event.constants';

/** Fan-out of document.progress events to the SSE connections of this instance. */
export abstract class IDocumentProgressService {
  abstract emit(event: DocumentProgressEvent): void;

  abstract forDocument(documentId: string): Observable<DocumentProgressEvent>;
}
