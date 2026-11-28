import { ArgumentsHost, Catch, HttpStatus, Logger } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { status } from '@grpc/grpc-js';
import type { Response } from 'express';

const HTTP_BY_GRPC: Partial<Record<number, HttpStatus>> = {
  [status.INVALID_ARGUMENT]: HttpStatus.BAD_REQUEST,
  [status.NOT_FOUND]: HttpStatus.NOT_FOUND,
  [status.ALREADY_EXISTS]: HttpStatus.CONFLICT,
  [status.FAILED_PRECONDITION]: HttpStatus.CONFLICT,
  [status.UNAVAILABLE]: HttpStatus.SERVICE_UNAVAILABLE,
  [status.DEADLINE_EXCEEDED]: HttpStatus.GATEWAY_TIMEOUT,
};

interface GrpcError {
  code: number;
  details: string;
}

const isGrpcError = (e: unknown): e is GrpcError =>
  typeof e === 'object' &&
  e !== null &&
  typeof (e as GrpcError).code === 'number' &&
  typeof (e as GrpcError).details === 'string';

/** Maps errors coming back from the Service Layer to meaningful HTTP status codes. */
@Catch()
export class GrpcExceptionFilter extends BaseExceptionFilter {
  private readonly logger = new Logger('gRPC');

  catch(exception: unknown, host: ArgumentsHost) {
    if (!isGrpcError(exception)) return super.catch(exception, host);

    const res = host.switchToHttp().getResponse<Response>();
    const httpStatus = HTTP_BY_GRPC[exception.code] ?? HttpStatus.BAD_GATEWAY;
    if (Number(httpStatus) >= 500) this.logger.error(exception.details);
    if (res.headersSent) return void res.end();
    res
      .status(httpStatus)
      .json({ statusCode: httpStatus, message: exception.details });
  }
}
