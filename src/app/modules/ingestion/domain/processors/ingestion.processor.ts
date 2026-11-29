import { Logger } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import {
  INGEST_QUEUE,
  IngestJob,
} from 'src/app/common/constants/queue.constants';
import { IIngestionPipelineService } from '../interfaces/ingestion-pipeline-service.interface';

/**
 * Consumes the ingest queue. Concurrency 1: every stage uses the one GPU.
 * Jobs are durable in Redis: if this process dies mid-job, BullMQ notices the
 * expired lock and hands the job out again when a worker comes back.
 */
@Processor(INGEST_QUEUE, { concurrency: 1 })
export class IngestionProcessor extends WorkerHost {
  private readonly logger = new Logger(IngestionProcessor.name);

  constructor(private readonly pipeline: IIngestionPipelineService) {
    super();
  }

  async process(job: Job<IngestJob>): Promise<void> {
    this.logger.log(
      `job ${job.id}: document ${job.data.documentId} (attempt ${job.attemptsMade + 1})`,
    );
    await this.pipeline.run(job.data.documentId);
  }
}
