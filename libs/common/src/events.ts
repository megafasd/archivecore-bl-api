import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  ClientProxy,
  ClientProviderOptions,
  Transport,
} from '@nestjs/microservices';
import { lastValueFrom } from 'rxjs';
import { loadConfig } from './config';

/**
 * Domain events on the Redis bus. conversation.deleted and document.deleted are
 * published by the service layer; their shapes mirror
 * ../service-layer/libs/common/src/events.ts and must stay in sync.
 */
export const EVENTS = {
  conversationDeleted: 'conversation.deleted',
  /** knowledge-service -> api-gateway removes files, ingestion-worker cancels the job. */
  documentDeleted: 'document.deleted',
  /** ingestion-worker -> api-gateway relays it to the browser over SSE. */
  documentProgress: 'document.progress',
} as const;

export interface DocumentDeletedEvent {
  documentId: string;
  conversationId: string;
}

export interface DocumentProgressEvent {
  documentId: string;
  status: string;
  /** 0..1 within the current stage, when known. */
  progress?: number;
  message?: string;
  error?: string;
  durationMs?: number;
}

export const EVENT_BUS_CLIENT = 'EVENT_BUS_CLIENT';

export const redisConnection = () => {
  const c = loadConfig();
  return { host: c.redisHost, port: c.redisPort };
};

export const eventBusClient = (): ClientProviderOptions => ({
  name: EVENT_BUS_CLIENT,
  transport: Transport.REDIS,
  options: redisConnection(),
});

@Injectable()
export class EventBus {
  private readonly logger = new Logger(EventBus.name);

  constructor(@Inject(EVENT_BUS_CLIENT) private readonly client: ClientProxy) {}

  /** Publishes and waits for Redis to accept it. Failures are logged, not thrown. */
  async publish(event: string, payload: object): Promise<void> {
    try {
      await lastValueFrom(this.client.emit(event, payload), {
        defaultValue: undefined,
      });
    } catch (e) {
      this.logger.error(`could not publish ${event}: ${(e as Error).message}`);
    }
  }
}

/** The BullMQ queue api-gateway fills and ingestion-worker drains. */
export const INGEST_QUEUE = 'ingest';

/**
 * BullMQ settings shared by producer and consumer. The key prefix keeps this
 * app's queue apart from any other BullMQ app on the same Redis.
 */
export const bullOptions = () => ({
  connection: redisConnection(),
  prefix: 'rag',
});

export interface IngestJob {
  documentId: string;
}
