/**
 * THE ASK READ ROUTES (G1): `GET /v1/agenda/asks`, `/:ask` and `/:ask/:child`, called as handlers with a scripted
 * `AskReads` (what the route does with the query string, the path and the engine's refusals) and with the real stub store
 * (what comes back whole).
 */
import { describe, expect, test } from 'bun:test';
import {
  AskConflictError,
  AskForbiddenError,
  AskNotFoundError,
  AskQueryError,
  AskRefusedError,
  type AskFindQuery,
} from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { ownerStanding } from '@ferretry/core-gate/contract/testing';
import { ApiError, type RouteHandler } from '@ferretry/kernel/contract';
import { owner, testArrival } from '@ferretry/kernel/testing';
import { AskReads, type AskChildName } from '../../../daemon/lib/ask-reads.ts';
import { agendaRoutes, type AgendaRouteParts } from '../../../daemon/routes.ts';

const FIND = 'GET /v1/agenda/asks';
const SHOW = 'GET /v1/agenda/asks/:ask';
const CHILD = 'GET /v1/agenda/asks/:ask/:child';

interface Call {
  readonly params?: Record<string, string>;
  readonly query?: Record<string, readonly string[]>;
  readonly headers?: Record<string, string>;
}

/** The routes over a reader; nothing else of the parts is touched by an ask read. */
const routesOver = (reads: Pick<AskReads, 'find' | 'show' | 'child'>) =>
  agendaRoutes({ reads } as unknown as AgendaRouteParts);

async function call(handler: RouteHandler, given: Call = {}) {
  try {
    const response = await handler({
      ...ownerStanding(),
      params: new Map(Object.entries(given.params ?? {})),
      request: {
        method: 'GET',
        path: '/v1/agenda/asks',
        query: new Map(Object.entries(given.query ?? {})),
        headers: new Map(Object.entries(given.headers ?? {})),
        arrival: testArrival(owner()),
        text: async () => '',
      },
    });
    return { status: response.status, headers: response.headers, body: response.body };
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    return {
      status: error.status,
      headers: new Map<string, string>(),
      body: JSON.stringify({ code: error.code, error: error.message }),
    };
  }
}

const EMPTY_PAGE = { v: 1, entity: 'ask', rows: [], next: null, version: 1, indexedAt: '2026-12-09T10:00:00.000Z' };

/** A reader that records the queries it is asked and answers an empty page. */
function recorder() {
  const finds: AskFindQuery[] = [];
  const children: Array<{ ref: string; which: AskChildName; query: unknown }> = [];
  const reads = {
    find: async (query: AskFindQuery) => {
      finds.push(query);
      return EMPTY_PAGE;
    },
    show: async (ref: string) => ({ id: ref }),
    child: async (ref: string, which: AskChildName, query: unknown) => {
      children.push({ ref, which, query });
      return EMPTY_PAGE;
    },
  } as unknown as AskReads;
  return { reads, finds, children };
}

describe(FIND, () => {
  test('reads lists as comma-separated, numbers as numbers and the rest as words', async () => {
    const { reads, finds } = recorder();
    const response = await call(routesOver(reads)[FIND], {
      query: {
        type: ['task,yesno'],
        state: ['open,answered'],
        in: ['ferret:f1'],
        key: ['k1'],
        requests: ['none'],
        reply: ['only'],
        search: ['colour'],
        sort: ['oldest'],
        cursor: ['abc'],
        limit: ['25'],
        since: ['7'],
      },
    });
    expect(response.status).toBe(200);
    expect(finds).toEqual([
      {
        type: ['task', 'yesno'],
        state: ['open', 'answered'],
        in: 'ferret:f1',
        key: 'k1',
        requests: 'none',
        reply: 'only',
        search: 'colour',
        sort: 'oldest',
        cursor: 'abc',
        limit: 25,
        since: 7,
      } as never,
    ]);
  });

  test('leaves a number that is not digits as it was written, for the engine to refuse, and skips empty names', async () => {
    const { reads, finds } = recorder();
    await call(routesOver(reads)[FIND], { query: { limit: ['ten'], since: ['-1'], type: [''], search: [''] } });
    expect(finds).toEqual([{ limit: 'ten', since: '-1' } as never]);
  });

  test('asks the engine for an empty query when the request names nothing', async () => {
    const { reads, finds } = recorder();
    expect((await call(routesOver(reads)[FIND])).status).toBe(200);
    expect(finds).toEqual([{}]);
  });

  test('answers a page whose tag a device holding it asks again for with a 304 and no body', async () => {
    const store = new StubAsksV2Store();
    await store.view('daemon').raise(
      { kind: 'yesno', title: 'Pick', why: 'Ready', raisedBy: 'daemon' },
      {
        requestId: 'tag:1' as never,
        raiseKey: 'test:tag:1',
      },
    );
    const handler = routesOver(new AskReads(store.view('agenda')))[FIND];
    const first = await call(handler);
    expect(first.status).toBe(200);
    expect(first.headers.get('content-type')).toBeDefined();
    const etag = first.headers.get('etag');
    expect(etag).toMatch(/^"/u);
    expect(JSON.parse(first.body).rows).toHaveLength(1);

    const held = await call(handler, { headers: { 'if-none-match': etag as string } });
    expect(held.status).toBe(304);
    expect(held.body).toBe('');
    expect(held.headers.get('etag')).toBe(etag as string);
    expect(held.headers.has('content-type')).toBe(false);

    const other = await call(handler, { headers: { 'if-none-match': '"something-else"' } });
    expect(other.status).toBe(200);
    expect(other.body).toBe(first.body);
  });

  test('says a query the engine refuses is a 400 that names the valid values', async () => {
    const store = new StubAsksV2Store();
    const response = await call(routesOver(new AskReads(store.view('agenda')))[FIND], {
      query: { type: ['nonsense'] },
    });
    expect(response.status).toBe(400);
    expect(JSON.parse(response.body)).toMatchObject({ code: 'bad-query' });
    expect(JSON.parse(response.body).error).toContain('types: ');
  });
});

describe(SHOW, () => {
  test('reads the ask the path names, decoded', async () => {
    const { reads } = recorder();
    const response = await call(routesOver(reads)[SHOW], { params: { ask: 'A%31' } });
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ id: 'A1' });
  });

  test('refuses a path parameter that is empty or not usable, before reading', async () => {
    const { reads } = recorder();
    for (const ask of ['', '..', '%2Fetc', '%E0%A4%A']) {
      const response = await call(routesOver(reads)[SHOW], { params: { ask } });
      expect(response.status).toBe(400);
      expect(JSON.parse(response.body)).toEqual({ code: 'invalid', error: 'the ask id in the path is not usable' });
    }
    expect((await call(routesOver(reads)[SHOW])).status).toBe(400);
  });

  test('answers 404 for an ask that is not there', async () => {
    const store = new StubAsksV2Store();
    const response = await call(routesOver(new AskReads(store.view('agenda')))[SHOW], { params: { ask: 'A999' } });
    expect(response.status).toBe(404);
    expect(JSON.parse(response.body).code).toBe('not-found');
  });
});

describe(CHILD, () => {
  test('answers 404 for a page an ask does not have, without reading', async () => {
    const { reads, children } = recorder();
    for (const child of ['', 'comments', 'Tabs']) {
      const response = await call(routesOver(reads)[CHILD], { params: { ask: 'A1', child } });
      expect(response.status).toBe(404);
      expect(JSON.parse(response.body)).toEqual({ code: 'not-found', error: 'no such page of an ask' });
    }
    expect((await call(routesOver(reads)[CHILD], { params: { ask: 'A1' } })).status).toBe(404);
    expect(children).toEqual([]);
  });

  test('reads each child page with a numeric limit and a cursor, and drops what is not usable', async () => {
    const { reads, children } = recorder();
    const handler = routesOver(reads)[CHILD];
    for (const child of ['tabs', 'messages', 'versions'])
      expect(
        (await call(handler, { params: { ask: 'A1', child }, query: { limit: ['5'], cursor: ['c1'] } })).status,
      ).toBe(200);
    await call(handler, { params: { ask: 'A2', child: 'tabs' }, query: { limit: ['many'], cursor: [''] } });
    await call(handler, { params: { ask: 'A3', child: 'tabs' } });
    expect(children).toEqual([
      { ref: 'A1', which: 'tabs', query: { limit: 5, cursor: 'c1' } },
      { ref: 'A1', which: 'messages', query: { limit: 5, cursor: 'c1' } },
      { ref: 'A1', which: 'versions', query: { limit: 5, cursor: 'c1' } },
      { ref: 'A2', which: 'tabs', query: {} },
      { ref: 'A3', which: 'tabs', query: {} },
    ]);
  });

  test('refuses an ask id in the path that is not usable', async () => {
    const { reads } = recorder();
    const response = await call(routesOver(reads)[CHILD], { params: { ask: '..', child: 'tabs' } });
    expect(response.status).toBe(400);
    expect(JSON.parse(response.body).code).toBe('invalid');
  });

  test('reads a real ask’s page, and answers 404 for one that is not there', async () => {
    const store = new StubAsksV2Store();
    const ref = await store
      .view('daemon')
      .raise(
        { kind: 'yesno', title: 'Pick', why: 'Ready', raisedBy: 'daemon' },
        { requestId: 'child:1' as never, raiseKey: 'test:child:1' },
      );
    const handler = routesOver(new AskReads(store.view('agenda')))[CHILD];
    const found = await call(handler, { params: { ask: ref as string, child: 'versions' } });
    expect(found.status).toBe(200);
    expect(JSON.parse(found.body)).toMatchObject({ v: 1, rows: expect.any(Array) });
    const gone = await call(handler, { params: { ask: 'A999', child: 'versions' } });
    expect(gone.status).toBe(404);
  });
});

describe('what the engine refuses is answered with its own status', () => {
  const failing = (error: unknown) =>
    routesOver({
      find: async () => {
        throw error;
      },
      show: async () => {
        throw error;
      },
      child: async () => {
        throw error;
      },
    } as unknown as AskReads);

  const cases: Array<[string, Error, number, string]> = [
    ['not found', new AskNotFoundError('A1'), 404, 'not-found'],
    ['forbidden', new AskForbiddenError('not yours'), 403, 'forbidden'],
    ['a reused request id', new AskConflictError('r1'), 409, 'request_id_reused'],
    ['a stale ask', new AskRefusedError('changed', 'ask_changed'), 409, 'ask_changed'],
    ['a full board', new AskRefusedError('full', 'full'), 409, 'full'],
    ['a read-only board', new AskRefusedError('ro', 'read-only'), 409, 'read-only'],
    ['a stale version', new AskRefusedError('stale', 'stale'), 409, 'stale'],
    ['a rate limit', new AskRefusedError('slow down', 'rate-limited'), 429, 'rate-limited'],
    ['a corrupt store', new AskRefusedError('corrupt', 'corrupt'), 500, 'corrupt'],
    ['any other refusal', new AskRefusedError('no', 'refused'), 400, 'refused'],
    ['a bad query', new AskQueryError('bad'), 400, 'bad-query'],
  ];
  for (const [name, error, status, code] of cases)
    test(`${name} is ${String(status)}`, async () => {
      const routes = failing(error);
      const params = { ask: 'A1', child: 'tabs' };
      for (const [route, given] of [
        [FIND, {}],
        [SHOW, { params }],
        [CHILD, { params }],
      ] as const) {
        const response = await call(routes[route], given);
        expect(response.status).toBe(status);
        expect(JSON.parse(response.body)).toEqual({ code, error: error.message });
      }
    });

  test('a failure that is not the engine’s is not turned into a status', async () => {
    const routes = failing(new TypeError('boom'));
    await expect(
      routes[FIND]({
        ...ownerStanding(),
        params: new Map(),
        request: {
          method: 'GET',
          path: '/',
          query: new Map(),
          headers: new Map(),
          arrival: testArrival(owner()),
          text: async () => '',
        },
      } as never),
    ).rejects.toThrow('boom');
  });
});
