import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import type { ClientGrpc } from '@nestjs/microservices';
import { Document } from 'src/app/common-proto/messages/domain_knowledge/document/document_entities';
import {
  CreateDocumentRequest,
  DOCUMENT_SERVICE_NAME,
  DocumentServiceClient,
  UpdateDocumentStatusRequest,
} from 'src/app/common-proto/messages/domain_knowledge/document/document_service';
import { KNOWLEDGE_GRPC_SERVICE } from 'src/app/common/constants/grpc.constants';
import { collectAllPages, grpcCall } from 'src/app/common/utils/grpc-call.util';
import {
  DocumentFilter,
  IDocumentService,
} from '../interfaces/document-service.interface';

@Injectable()
export class DocumentService extends IDocumentService implements OnModuleInit {
  private documentServiceClient: DocumentServiceClient;

  constructor(
    @Inject(KNOWLEDGE_GRPC_SERVICE) private readonly clientGrpc: ClientGrpc,
  ) {
    super();
  }

  onModuleInit() {
    this.documentServiceClient =
      this.clientGrpc.getService<DocumentServiceClient>(DOCUMENT_SERVICE_NAME);
  }

  async createDocument(payload: CreateDocumentRequest): Promise<Document> {
    const { document } = await grpcCall(() =>
      this.documentServiceClient.createDocument(payload),
    );
    return document!;
  }

  async getDocument(id: string): Promise<Document> {
    const { document } = await grpcCall(() =>
      this.documentServiceClient.getDocument({ id }),
    );
    return document!;
  }

  listDocuments(filter: DocumentFilter): Promise<Document[]> {
    return collectAllPages((page, limit) =>
      grpcCall(() =>
        this.documentServiceClient.listDocuments({
          page,
          limit,
          scope: filter.scope ?? '',
          conversationId: filter.conversationId ?? '',
        }),
      ),
    );
  }

  async updateDocumentStatus(
    payload: UpdateDocumentStatusRequest,
  ): Promise<Document> {
    const { document } = await grpcCall(() =>
      this.documentServiceClient.updateDocumentStatus(payload),
    );
    return document!;
  }

  async updateDocumentNote(id: string, note: string): Promise<Document> {
    const { document } = await grpcCall(() =>
      this.documentServiceClient.updateDocumentNote({ id, note }),
    );
    return document!;
  }

  async deleteDocument(id: string): Promise<void> {
    await grpcCall(() => this.documentServiceClient.deleteDocument({ id }));
  }
}
