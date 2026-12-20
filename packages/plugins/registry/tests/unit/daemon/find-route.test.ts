import { describe, expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import type { RegistryFindAnswer, RegistryFindOpened, RegistryFindQuery } from '../../../contract/find.ts';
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
    open: async () => undefined,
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
  return [error.status, error.code ?? ''];
};

describe('GET /v1/registry-find', () => {
  test('is a read under fleet use', () => {
    const [route] = registryFindRoutes({ search: async () => EMPTY, open: async () => undefined });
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

describe('GET /v1/registry-find/:id', () => {
  const ID = `fit_${'A'.repeat(22)}`;

  const read = async (id: string, found: RegistryFindOpened | Error | undefined, sharing = true) => {
    const seen: [string, boolean][] = [];
    const route = registryFindRoutes({
      search: async () => EMPTY,
      open: async (asked, includeYours) => {
        seen.push([asked, includeYours]);
        if (found instanceof Error) throw found;
        return found;
      },
    }).find(each => each.path === '/v1/registry-find/:id') as ReturnType<typeof registryFindRoutes>[number];
    const answered = await route
      .handle({
        params: new Map([['id', id]]),
        governance: { governed: true, decide: () => ({ allowed: sharing }) },
      } as unknown as RouteContext)
      .then(
        response => [response.status, JSON.parse(response.body) as unknown] as const,
        (error: ApiError) => [error.status, error.code] as const,
      );
    return { answered, seen };
  };

  const opened: RegistryFindOpened = {
    item: {
      id: ID,
      kind: 'mcp',
      name: 'pdf',
      list: { id: 'mcp-registry', name: 'MCP Registry', type: 'public' },
      signed: false,
      installed: false,
      update: false,
      screens: false,
    },
    open: { sheet: 'public-item', list: 'mcp-registry', key: 'pdf' },
  };

  test('answers the row and where it opens, telling the service what the caller may read', async () => {
    expect(await read(ID, opened, false)).toEqual({ answered: [200, opened], seen: [[ID, false]] });
  });

  test('is 404 for a row the index no longer has, and for an id that is not one', async () => {
    expect((await read(ID, undefined)).answered).toEqual([404, 'find_item_unknown']);
    expect(await read('../etc', opened)).toEqual({ answered: [404, 'find_item_unknown'], seen: [] });
  });

  test('is 503 while the index is not ready', async () => {
    expect((await read(ID, new FindIndexUnavailable('down'))).answered).toEqual([503, 'find_unavailable']);
  });
});
