import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import type { ClientGrpc } from '@nestjs/microservices';
import { firstValueFrom, Observable } from 'rxjs';
import {
  CHUNK_SERVICE_NAME,
  ChunkServiceClient,
  CONVERSATION_SERVICE_NAME,
  ConversationServiceClient,
  DOCUMENT_SERVICE_NAME,
  DocumentServiceClient,
  HEALTH_SERVICE_NAME,
  HealthServiceClient,
} from '../generated/rag';

export const RAG_GRPC = Symbol('RAG_GRPC');

/** Turns each `(req) => Observable<T>` method of a generated gRPC client into `(req) => Promise<T>`. */
type Promised<T> = {
  [K in keyof T]: T[K] extends (req: infer R) => Observable<infer O>
    ? (req: R) => Promise<O>
    : never;
};

function promised<T extends object>(client: T): Promised<T> {
  return new Proxy(client, {
    get: (target, method) => (req: unknown) =>
      firstValueFrom(
        (
          target as Record<string | symbol, (r: unknown) => Observable<unknown>>
        )[method](req),
      ),
  }) as unknown as Promised<T>;
}

/** Typed, promise-based access to the Service Layer. The Business Layer's only path to data. */
@Injectable()
export class RagClient implements OnModuleInit {
  health!: Promised<HealthServiceClient>;
  documents!: Promised<DocumentServiceClient>;
  chunks!: Promised<ChunkServiceClient>;
  conversations!: Promised<ConversationServiceClient>;

  constructor(@Inject(RAG_GRPC) private readonly grpc: ClientGrpc) {}

  onModuleInit() {
    const get = <T extends object>(name: string) =>
      promised(this.grpc.getService<T>(name));
    this.health = get<HealthServiceClient>(HEALTH_SERVICE_NAME);
    this.documents = get<DocumentServiceClient>(DOCUMENT_SERVICE_NAME);
    this.chunks = get<ChunkServiceClient>(CHUNK_SERVICE_NAME);
    this.conversations = get<ConversationServiceClient>(
      CONVERSATION_SERVICE_NAME,
    );
  }
}
