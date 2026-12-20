import { describe, expect, test } from 'bun:test';
import manifest from '../../../manifest.ts';
import { projectHistoryRoutes } from '../../../daemon/routes/project-history.ts';
import { BoardError } from '../../../daemon/lib/board/index.ts';
import type { ProjectHistoryQuery } from '../../../contract/index.ts';
import { PROJECT_ID } from './fixtures.ts';

const call = (query: Record<string, string>) =>
  ({
    request: {
      method: 'GET',
      path: '/v1/board/history',
      query: new Map(Object.entries(query).map(([key, value]) => [key, [value]])),
      headers: new Map(),
      arrival: { kind: 'local' },
      text: async () => '',
    },
    params: new Map<string, string>(),
  }) as never;

const KEY = 'GET /v1/board/history';
const served = { v: 1, entries: [], next: null };

const stub = () => {
  const seen: ProjectHistoryQuery[] = [];
  const handlers = projectHistoryRoutes({
    page: async query => {
      seen.push(query);
      return served as never;
    },
  });
  return { handlers, seen };
};

describe('GET /v1/board/history', () => {
  test('reads the query as the schema spells it, a field given empty as not given, and answers the page', async () => {
    const { handlers, seen } = stub();
    const answered = await handlers[KEY](call({ project: PROJECT_ID, topic: '^A12', before: '', limit: '10' }));
    expect(answered.status).toBe(200);
    expect(JSON.parse(answered.body as string)).toEqual(served);
    expect(seen).toEqual([{ project: PROJECT_ID, topic: 'A12', limit: 10 }]);
  });

  test('a query that is not usable is a 400 that says which field', async () => {
    const { handlers, seen } = stub();
    for (const [query, field] of [
      [{ limit: '0' }, 'limit'],
      [{ topic: 'F12' }, 'topic'],
      [{ project: 'nope' }, 'project'],
    ] as const) {
      const failure = await handlers[KEY](call(query)).catch(
        (error: unknown) => error as { status: number; message: string },
      );
      expect((failure as { status: number }).status).toBe(400);
      expect((failure as { message: string }).message).toContain(`the history query is not usable: ${field}`);
    }
    expect(seen).toHaveLength(0);
  });

  test('a refusal of the board (a cursor of another listing) is its own answer, not a crash', async () => {
    const handlers = projectHistoryRoutes({
      page: async () => {
        throw new BoardError('invalid', 'the cursor is not one this listing issued; start from the first page');
      },
    });
    const failure = (await handlers[KEY](call({ before: 'x' })).catch((error: unknown) => error)) as { status: number };
    expect(failure.status).toBe(400);
  });
});

describe('the governance of the route', () => {
  const route = manifest.actions.routes.find(candidate => candidate.key === KEY);

  test('is the history child page’s own entry: operator, any caller, fleet use, never stored, audited as a read', () => {
    const task = manifest.actions.routes.find(candidate => candidate.key === 'GET /v1/board/tasks/:taskId/history');
    expect(route).toBeDefined();
    for (const field of ['minimum', 'caller', 'capability', 'noStore', 'audit', 'guard'] as const) {
      expect(route?.[field]).toEqual(task?.[field]);
    }
    expect(route?.keep).not.toBe(true);
  });

  test('has a command line verb', () => {
    expect(manifest.actions.cli.some(verb => verb.verb === 'board history')).toBe(true);
  });
});
