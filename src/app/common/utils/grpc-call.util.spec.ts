import { status } from '@grpc/grpc-js';
import { HttpException } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import { collectAllPages, grpcCall, MAX_PAGE_SIZE } from './grpc-call.util';
import { handleGrpcError } from './grpc-error-handler.util';

const grpcError = (code: number, details: string) =>
  Object.assign(new Error(details), { code, details });

describe('handleGrpcError', () => {
  it.each([
    [status.NOT_FOUND, 404],
    [status.INVALID_ARGUMENT, 400],
    [status.ALREADY_EXISTS, 409],
    [status.UNAVAILABLE, 503],
    [status.INTERNAL, 502],
  ])('maps gRPC %i to HTTP %i', (code, http) => {
    let caught: unknown;
    try {
      handleGrpcError(grpcError(code, 'boom'));
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(HttpException);
    expect((caught as HttpException).getStatus()).toBe(http);
    expect((caught as HttpException).message).toBe('boom');
  });

  it('rethrows anything else unchanged', () => {
    const e = new Error('plain');
    expect(() => handleGrpcError(e)).toThrow(e);
  });
});

describe('grpcCall', () => {
  it('resolves the first value', async () => {
    await expect(grpcCall(() => of(42))).resolves.toBe(42);
  });

  it('turns a gRPC failure into an HttpException', async () => {
    await expect(
      grpcCall(() => throwError(() => grpcError(status.NOT_FOUND, 'gone'))),
    ).rejects.toMatchObject({ message: 'gone', status: 404 });
  });
});

describe('collectAllPages', () => {
  it('stops after a short page', async () => {
    const fetch = jest.fn((page: number) =>
      Promise.resolve({
        count: MAX_PAGE_SIZE + 1,
        items: page === 1 ? Array(MAX_PAGE_SIZE).fill(page) : [page],
      }),
    );
    const all = await collectAllPages(fetch);
    expect(all).toHaveLength(MAX_PAGE_SIZE + 1);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenLastCalledWith(2, MAX_PAGE_SIZE);
  });

  it('stops once count is reached on a full page', async () => {
    const fetch = jest.fn(() =>
      Promise.resolve({
        count: MAX_PAGE_SIZE,
        items: Array<number>(MAX_PAGE_SIZE).fill(1),
      }),
    );
    await collectAllPages(fetch);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('returns [] for an empty list', async () => {
    await expect(
      collectAllPages(() => Promise.resolve({ count: 0, items: [] })),
    ).resolves.toEqual([]);
  });
});
