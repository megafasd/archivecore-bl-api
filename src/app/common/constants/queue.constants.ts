/** The BullMQ queue the document module fills and the ingestion module drains. */
export const INGEST_QUEUE = 'ingest';

export interface IngestJob {
  documentId: string;
}
