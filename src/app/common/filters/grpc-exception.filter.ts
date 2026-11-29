import { ArgumentsHost, Catch, Logger } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import type { Response } from 'express';
import { httpStatusOf, isGrpcError } from '../utils/grpc-error-handler.util';

/**
 * Safety net for gRPC errors that reach a route without going through
 * handleGrpcError: maps them to an HTTP status instead of a bare 500.
 */
@Catch()
export class GrpcExceptionFilter extends BaseExceptionFilter {
  private readonly logger = new Logger('gRPC');

  catch(exception: unknown, host: ArgumentsHost) {
    if (!isGrpcError(exception)) return super.catch(exception, host);

    const res = host.switchToHttp().getResponse<Response>();
    const httpStatus = httpStatusOf(exception.code);
    if (Number(httpStatus) >= 500) this.logger.error(exception.details);
    if (res.headersSent) return void res.end();
    res
      .status(httpStatus)
      .json({ statusCode: httpStatus, message: exception.details });
  }
}
