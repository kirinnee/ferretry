import { describe, expect, test } from 'bun:test';
import { run } from './harness.ts';

const route = 'GET /v1/board/work/join/:taskId';
const report = {
  at: '2026-12-20T10:00:00.000Z',
  intent: 'F3',
  refused: [],
  units: [],
  invalidations: [],
  waits: [],
  clashes: [],
  trains: [],
  approval: 'lead',
};

describe('the registered board join verb', () => {
  test('should show the preview through the real CLI half and make only a read', async () => {
    const result = await run('board join', {
      args: ['&F3'],
      options: { replaces: 'F1', reason: 'new goal' },
      answers: { [route]: report },
    });
    expect(result.code).toBe(0);
    expect(result.out).toContain('Join preview for &F3');
    expect(result.calls).toEqual([
      { route, init: { params: { taskId: 'F3' }, query: { replaces: 'F1', reason: 'new goal' } } },
    ]);
  });
  test('should support JSON and refuse a missing intent without making a request', async () => {
    const json = await run('board join', { args: ['F3'], options: { json: true }, answers: { [route]: report } });
    expect(JSON.parse(json.out)).toEqual(report);
    const invalid = await run('board join');
    expect(invalid.code).toBe(1);
    expect(invalid.calls).toEqual([]);
  });
});

test('R5: registered CLI previews a verified lead replacement of disjoint work through the real route', async () => {
  const { workJoinRead } = await import('../../../daemon/work-join-wiring.ts');
  const { workJoinRoutes } = await import('../../../daemon/routes/work-join.ts');
  const { BoardService } = await import('../../../daemon/lib/board/service.ts');
  const { MemoryBoardStore, world, MACHINE } = await import('../../support/board.ts');
  const { joinTask, JOIN_AT } = await import('../../support/join.ts');
  const store = new MemoryBoardStore([joinTask('F1', {}, { files: ['old'] }), joinTask('F3', {}, { files: ['new'] })]);
  const ports = world({ store });
  const service = new BoardService(ports);
  const read = workJoinRead({
    store,
    lanes: ports.lanes,
    machineId: () => MACHINE,
    now: () => JOIN_AT,
    running: async () => new Set(['reviewer']),
    roundRoles: () => [
      { liveRoles: async () => [{ task: 'F1', ferret: 'reviewer', project: store.cards.get('F1')!.projectId }] },
    ],
    standing: (caller, task) => service.standing(caller, task),
  });
  const handler = workJoinRoutes(read)[route];
  const result = await run('board join', {
    args: ['F3'],
    options: { replaces: 'F1', reason: 'new goal', json: true },
    answers: {
      [route]: async (call: { init?: { params?: Record<string, string>; query?: Record<string, string> } }) => {
        const response = await handler({
          params: new Map(Object.entries(call.init?.params ?? {})),
          request: { query: new Map(Object.entries(call.init?.query ?? {}).map(([key, value]) => [key, [value]])) },
          credential: { tokenClass: 'ferret', ferret: 'lead' },
        } as never);
        return JSON.parse(String((response as { body: string }).body));
      },
    },
  });
  expect(result.code).toBe(0);
  expect(JSON.parse(result.out).invalidations[0]).toMatchObject({
    task: 'F1',
    by: 'F3',
    source: 'lead',
    running: true,
  });
  expect(JSON.parse(result.out).approval).toBe('owner');
  expect(store.cards.get('F1')?.work?.stage).toBe('work');
});
