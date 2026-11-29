import { firstValueFrom, Observable } from 'rxjs';
import { handleGrpcError } from './grpc-error-handler.util';

/**
 * Awaits a unary call of a generated gRPC client. Failures go through
 * handleGrpcError, so callers see HttpExceptions.
 */
export async function grpcCall<T>(call: () => Observable<T>): Promise<T> {
  try {
    return await firstValueFrom(call());
  } catch (e) {
    handleGrpcError(e);
  }
}

/** Largest page the service layer returns. */
export const MAX_PAGE_SIZE = 100;

/** Fetches every page of a paged list RPC ({ count, items }) and concatenates the items. */
export async function collectAllPages<T>(
  fetchPage: (
    page: number,
    limit: number,
  ) => Promise<{ count: number; items: T[] }>,
): Promise<T[]> {
  const all: T[] = [];
  for (let page = 1; ; page++) {
    const { count, items } = await fetchPage(page, MAX_PAGE_SIZE);
    all.push(...items);
    if (items.length < MAX_PAGE_SIZE || all.length >= count) return all;
  }
}
