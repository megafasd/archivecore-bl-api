import { ClientProviderOptions, Transport } from '@nestjs/microservices';
import { getProtoPath } from '../utils/proto-path.util';

/** Embedding batches exceed gRPC's 4 MB default. */
export const GRPC_MAX_MESSAGE = 64 * 1024 * 1024;

/** Loader options must match ts-proto: camelCase fields, int64 as number, enums as names. */
export const grpcLoader = {
  keepCase: false,
  longs: Number,
  enums: String,
  defaults: true,
  includeDirs: [getProtoPath('')],
};

/**
 * A ClientsModule entry for one service-layer package.
 * @param name     injection token, `<DOMAIN>_GRPC_SERVICE`
 * @param pkg      proto package (generated `<DOMAIN>_SERVICE_API_PACKAGE_NAME`)
 * @param protoPath file under common-proto/proto declaring the package
 * @param url      host:port of the service layer
 */
export function grpcClientOptions(
  name: string,
  pkg: string,
  protoPath: string,
  url: string,
): ClientProviderOptions {
  return {
    name,
    transport: Transport.GRPC,
    options: {
      package: pkg,
      protoPath: getProtoPath(protoPath),
      url,
      loader: grpcLoader,
      maxReceiveMessageLength: GRPC_MAX_MESSAGE,
      maxSendMessageLength: GRPC_MAX_MESSAGE,
    },
  };
}
