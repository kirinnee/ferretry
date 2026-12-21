import { describe, expect, test } from 'bun:test';
import { findRoutes } from '../../daemon/routes/find.ts';
import { FindQuerySchema, type FindQuery } from '../../contract/index.ts';
import { changesParams, findParams, NO_BOARD_FILTERS, toServerQuery } from '../../app/lib/board-model.ts';
import { CHILD, PROJECT } from './app/board-support.ts';

/**
 * B3 fix 1 (H1): the board's Ferret filter reaches Find end to end: the app spells it, the route reads it, the query keeps it.
 */

const call = (params: URLSearchParams) =>
  ({
    request: {
      method: 'GET',
      path: '/v1/board/find',
      query: new Map([...params.keys()].map(key => [key, [params.get(key) ?? '']])),
      headers: new Map(),
      arrival: { kind: 'local' },
      text: async () => '',
    },
    params: new Map<string, string>(),
  }) as never;

const asked: FindQuery[] = [];
const handlers = findRoutes({
  page: async query => {
    asked.push(query);
    return { v: 1, tasks: [], next: null, version: 1, category: null, laneSet: null };
  },
  delta: async query => {
    asked.push(query);
    return { v: 1, tasks: [], gone: [], reset: false, version: 1 };
  },
  counts: async () => ({
    counts: { privateHidden: 0, closedHidden: 0, stale: 0, orphaned: 0, active: 0 },
    lanes: {},
    version: 1,
    quarantined: [],
  }),
  history: async () => ({ events: [], before: null }),
});

describe('the Ferret filter, from the app to the query', () => {
  const query = { ...toServerQuery(NO_BOARD_FILTERS), ferret: CHILD, project: PROJECT };

  test('a lane page the app asks for carries the ferret into the daemon’s query', async () => {
    asked.length = 0;
    const lane = { kind: 'lane', project: PROJECT, lane: 'built', visibility: 'private' } as const;
    await handlers['GET /v1/board/find'](call(findParams(query, lane)));
    expect(asked[0]?.ferret).toBe(CHILD);
    expect(asked[0]?.lane).toBe('built');
  });

  test('a delta the app asks for carries it too', async () => {
    asked.length = 0;
    await handlers['GET /v1/board/find'](call(changesParams(query, 5)));
    expect(asked[0]?.ferret).toBe(CHILD);
    expect(asked[0]?.since).toBe(5);
  });

  test('the schema refuses a ferret that is not one', () => {
    expect(FindQuerySchema.safeParse({ project: PROJECT, lane: 'plan', ferret: '' }).success).toBe(false);
  });
});
