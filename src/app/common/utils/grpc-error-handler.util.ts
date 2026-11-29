import { status } from '@grpc/grpc-js';
import { HttpException, HttpStatus, Logger } from '@nestjs/common';

const HTTP_BY_GRPC: Partial<Record<number, HttpStatus>> = {
  [status.INVALID_ARGUMENT]: HttpStatus.BAD_REQUEST,
  [status.NOT_FOUND]: HttpStatus.NOT_FOUND,
  [status.ALREADY_EXISTS]: HttpStatus.CONFLICT,
  [status.FAILED_PRECONDITION]: HttpStatus.CONFLICT,
  // A compare-and-set lost (e.g. the chunk changed since it was read).
  [status.ABORTED]: HttpStatus.CONFLICT,
  [status.UNAVAILABLE]: HttpStatus.SERVICE_UNAVAILABLE,
  [status.DEADLINE_EXCEEDED]: HttpStatus.GATEWAY_TIMEOUT,
};

export interface GrpcError {
  code: number;
  details: string;
}

export const isGrpcError = (e: unknown): e is GrpcError =>
  typeof e === 'object' &&
  e !== null &&
  typeof (e as GrpcError).code === 'number' &&
  typeof (e as GrpcError).details === 'string';

/** HTTP status for a gRPC status code from the service layer. */
export const httpStatusOf = (code: number): HttpStatus =>
  HTTP_BY_GRPC[code] ?? HttpStatus.BAD_GATEWAY;

const logger = new Logger('gRPC');

/**
 * Rethrows an error from a service-layer call as an HttpException with a
 * meaningful status (NOT_FOUND -> 404, INVALID_ARGUMENT -> 400, ...).
 * Anything that is not a gRPC error is rethrown unchanged.
 */
export function handleGrpcError(e: unknown): never {
  if (!isGrpcError(e)) throw e;
  const httpStatus = httpStatusOf(e.code);
  if (Number(httpStatus) >= 500) logger.error(e.details);
  throw new HttpException(
    { statusCode: httpStatus, message: e.details },
    httpStatus,
  );
}
