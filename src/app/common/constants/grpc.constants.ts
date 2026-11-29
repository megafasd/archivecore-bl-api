/** ClientGrpc injection tokens, one per service-layer domain. */
export const KNOWLEDGE_GRPC_SERVICE = 'KNOWLEDGE_GRPC_SERVICE';
export const CONVERSATION_GRPC_SERVICE = 'CONVERSATION_GRPC_SERVICE';

/** Health checks of the service layer, one client per domain URL. */
export const KNOWLEDGE_HEALTH_GRPC_SERVICE = 'KNOWLEDGE_HEALTH_GRPC_SERVICE';
export const CONVERSATION_HEALTH_GRPC_SERVICE =
  'CONVERSATION_HEALTH_GRPC_SERVICE';

/** Proto files the clients load (aggregators of each domain). */
export const KNOWLEDGE_PROTO = 'domain_knowledge/knowledge_service.proto';
export const CONVERSATION_PROTO =
  'domain_conversation/conversation_service.proto';
export const HEALTH_PROTO = 'health/grpc-health-check.proto';
