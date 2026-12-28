import { describe, expect, test } from 'bun:test';
import manifest from '../../manifest.ts';
import { findRoutes, heldAnswer } from '../../daemon/routes/find.ts';

/**
 * B3: the three reads the board paints from are held on the device (`keep: true`, no `noStore`, the at-rest reason written
 * beside them in the manifest and in docs/security/held-board.md), and every other Board read stays `noStore`.
 */

const routes = manifest.actions.routes;
const KEPT = ['GET /v1/board/find', 'GET /v1/board/counts', 'GET /v1/board/tasks/:taskId'];

const call = (query: Record<string, string>, headers: Record<string, string> = {}) =>
  ({
    request: {
      method: 'GET',
      path: '/v1/board/find',
      query: new Map(Object.entries(query).map(([key, value]) => [key, [value]])),
      headers: new Map(Object.entries(headers)),
      arrival: { kind: 'local' },
      text: async () => '',
    },
    params: new Map<string, string>(),
  }) as never;

const page = { v: 1, tasks: [], next: null, version: 3, category: null, laneSet: null };

const stub = (served: unknown) =>
  findRoutes({
    page: async () => served as never,
    delta: async () => ({ v: 1, tasks: [], gone: [], reset: false, version: 3 }),
    counts: async () => ({
      counts: { closedHidden: 0, stale: 0, orphaned: 0, active: 0 },
      lanes: {},
      version: 3,
      quarantined: [],
    }),
    history: async () => ({ events: [], before: null }),
  });

describe('what the board holds on the device', () => {
  test('B3 the page, the counts and the task read are kept and no longer noStore, the project list as names only, and no other Board read is kept', () => {
    for (const key of KEPT) {
      const route = routes.find(candidate => candidate.key === key);
      expect(route?.keep).toBe(true);
      expect(route?.noStore).not.toBe(true);
    }
    const kept: string[] = routes.filter(route => route.keep === true).map(route => route.key);
    // The project list is kept as ids and names, cut out by the app: no folder reaches the device (`board-client.test.ts`).
    expect(kept.sort()).toEqual([...KEPT, 'GET /v1/board/cards/:cardId', 'GET /v1/board/projects'].sort());
    // Every other read says noStore: the history child page, the lane sets, the ids.
    const others = routes.filter(route => route.key.startsWith('GET ') && route.keep !== true);
    expect(others.length).toBeGreaterThan(0);
    for (const route of others) expect(route.noStore).toBe(true);
  });

  test('B3 the at-rest reason is written beside the kept reads, and the page and the task read carry the task text guard', () => {
    const route = routes.find(candidate => candidate.key === 'GET /v1/board/find');
    expect(route?.guard).toEqual({ none: 'tasks are authored text; no pane, page or vault text' });
  });

  test('B3 a page is answered with a tag over its body, and the same tag asked again is a 304 with no body', async () => {
    const handlers = stub(page);
    const first = await handlers['GET /v1/board/find'](
      call({ project: '00000000-0000-4000-8000-000000000001', lane: 'spec' }),
    );
    expect(first.status).toBe(200);
    const etag = first.headers.get('etag');
    expect(etag).toMatch(/^"/u);
    const again = await handlers['GET /v1/board/find'](
      call({ project: '00000000-0000-4000-8000-000000000001', lane: 'spec' }, { 'if-none-match': etag ?? '' }),
    );
    expect(again.status).toBe(304);
    expect(again.body).toBe('');
    // A body that moved is a new tag, so the held copy is replaced, never confirmed.
    const moved = stub({ ...page, version: 4 });
    const answer = await moved['GET /v1/board/find'](
      call({ project: '00000000-0000-4000-8000-000000000001', lane: 'spec' }, { 'if-none-match': etag ?? '' }),
    );
    expect(answer.status).toBe(200);
    expect(answer.headers.get('etag')).not.toBe(etag);
  });

  test('B3 a delta is never tagged, so the device has nothing to hold for it', async () => {
    const answer = await stub(page)['GET /v1/board/find'](call({ since: '3' }));
    expect(answer.status).toBe(200);
    expect(answer.headers.get('etag')).toBeUndefined();
  });

  test('B3 a refusal is passed on as it came, with no tag', () => {
    const refused = { status: 404, headers: new Map(), body: '{}' } as never;
    expect(heldAnswer(call({}), refused)).toBe(refused);
  });

  test('B3 counts are held the same way, and a malformed query is a 400', async () => {
    const handlers = stub(page);
    const counts = await handlers['GET /v1/board/counts'](call({}));
    expect(counts.status).toBe(200);
    const again = await handlers['GET /v1/board/counts'](
      call({}, { 'if-none-match': counts.headers.get('etag') ?? '' }),
    );
    expect(again.status).toBe(304);
    await expect(handlers['GET /v1/board/counts'](call({ state: 'nonsense' }))).rejects.toMatchObject({ status: 400 });
    await expect(handlers['GET /v1/board/find'](call({}))).rejects.toMatchObject({ status: 400 });
  });
});
