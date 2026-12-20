import { describe, expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import type { RegistryFindAnswer, RegistryFindQuery } from '../../../contract/find.ts';
import { FindIndexUnavailable } from '../../../daemon/lib/find/port.ts';
import { FindCursorRefused } from '../../../daemon/lib/find/service.ts';
import type { RouteContext } from '../../../daemon/lib/http.ts';
import { registryFindRoutes } from '../../../daemon/lib/routes/registry-find.ts';

const EMPTY: RegistryFindAnswer = { items: [], lists: [], indexing: false };

const queryOf = (url: string): Map<string, string[]> =>
  new Map([...new URL(url, 'http://daemon.test').searchParams].map(([name, value]) => [name, [value]]));

const call = async (
  url: string,
  options: { readonly sharing?: boolean; readonly fail?: Error } = {},
): Promise<{ query: RegistryFindQuery; includeYours: boolean; status: number }> => {
  let seen: { query: RegistryFindQuery; includeYours: boolean } | undefined;
  const [route] = registryFindRoutes({
    search: async (query, includeYours) => {
      if (options.fail !== undefined) throw options.fail;
      seen = { query, includeYours };
      return EMPTY;
    },
  });
  const context = {
    request: { method: 'GET', headers: new Map(), query: queryOf(url) },
    ...(options.sharing === undefined
      ? {}
      : { governance: { governed: true, decide: () => ({ allowed: options.sharing }) } }),
  } as unknown as RouteContext;
  const response = await (route as NonNullable<typeof route>).handle(context);
  return { ...(seen as NonNullable<typeof seen>), status: response.status };
};

const refusal = async (url: string, fail?: Error): Promise<[number, string]> => {
  const error = await call(url, fail === undefined ? {} : { fail }).then(
    () => undefined,
    thrown => thrown as ApiError,
  );
  if (!(error instanceof ApiError)) throw error ?? new Error('it answered');
  return [error.status, error.code];
};

describe('GET /v1/registry-find', () => {
  test('is a read under fleet use', () => {
    const [route] = registryFindRoutes({ search: async () => EMPTY });
    expect(route).toMatchObject({
      method: 'GET',
      path: '/v1/registry-find',
      noStore: true,
      capability: { capability: 'fleet', axis: 'use' },
    });
  });

  test('takes the query string, treating an empty field as not given', async () => {
    const seen = await call('/v1/registry-find?q=jq&kind=&limit=10', { sharing: true });
    expect(seen).toEqual({ query: { q: 'jq', limit: 10 }, includeYours: true, status: 200 });
  });

  test('includes your own registries only for a caller who may read them', async () => {
    expect((await call('/v1/registry-find', { sharing: false })).includeYours).toBe(false);
    expect((await call('/v1/registry-find')).includeYours).toBe(false);
  });

  test('refuses a bad field by its name, never echoing what was typed', async () => {
    expect(await refusal('/v1/registry-find?limit=999')).toEqual([400, 'invalid_request']);
  });

  test('answers a cursor it did not issue, and an index that is not ready, in words', async () => {
    expect(await refusal('/v1/registry-find?cursor=x', new FindCursorRefused())).toEqual([400, 'invalid_cursor']);
    expect(await refusal('/v1/registry-find', new FindIndexUnavailable('down'))).toEqual([503, 'find_unavailable']);
    await expect(call('/v1/registry-find', { fail: new Error('bug') })).rejects.toThrow('bug');
  });
});
