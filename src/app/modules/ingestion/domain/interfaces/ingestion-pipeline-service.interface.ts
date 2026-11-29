/**
 * Turns an uploaded file into embedded chunks: extract or transcribe, add
 * keyframe captions and delivery/tone lines, chunk, embed, store.
 */
export abstract class IIngestionPipelineService {
  /** Never throws: failures are recorded on the document as status "failed". */
  abstract run(documentId: string): Promise<void>;

  /** Stops a queued or running job from writing further results. */
  abstract cancel(documentId: string): void;
}
