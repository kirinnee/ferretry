import { expect, test } from 'bun:test';
import { BoardConfigSchema, type Task, type WorkBlock } from '../../../contract/index.ts';
import { workPlanner, type WorkPlannerNeeds } from '../../../daemon/work-wiring.ts';
import { MemoryBoardStore, MACHINE, NOW, PROJECT, lanes } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const LATER = '2026-10-30T10:01:00.000Z';
const named = (id: string, work: Partial<WorkBlock> = {}): Task => ({ ...workTask({ triage: triage(), ...work }), id });
const world = (tasks: readonly Task[], over: Partial<WorkPlannerNeeds> = {}) => {
  const store = new MemoryBoardStore(tasks);
  const warnings: string[] = [];
  const published: unknown[] = [];
  const needs: WorkPlannerNeeds = {
    store,
    kernel: {
      clock: { now: () => LATER },
      log: { warn: (message: string) => warnings.push(message) },
      events: { publish: (_type: unknown, value: unknown) => published.push(value) },
    } as never,
    service: { laneSetsFor: async () => new Map([[PROJECT, lanes(PROJECT)]]) },
    obligations: { openAll: async () => new Map() },
    ferrets: { list: async () => [] },
    machineId: () => MACHINE,
    config: () => BoardConfigSchema.parse({}),
    usage: () => undefined,
    projects: () => undefined,
    roundRoles: () => [],
    zone: 'UTC',
    ...over,
  };
  return { store, needs, warnings, published, job: workPlanner(needs) };
};

test('the wired job commits deadlines before even entering a held roster read', async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<never[]>();
  const r = world([named('F1', { deadline: NOW, triage: undefined })], {
    ferrets: {
      list: async () => {
        entered.resolve();
        return await release.promise;
      },
    },
  });
  const ticking = r.job.tick();
  try {
    await entered.promise;
    expect(r.store.cards.get('F1')?.work?.stage).toBe('failed');
    expect(r.published).toEqual([{ projectId: PROJECT, taskIds: ['F1'] }]);
  } finally {
    release.resolve([]);
  }
  expect((await ticking).failed).toEqual(['F1']);
});

test('preview writes nothing and wiring reads roles and asks through their ports', async () => {
  const r = world([named('F1')], {
    config: () => undefined,
    machineId: () => undefined,
    ferrets: { list: async () => [{ id: 'a' }] as never },
    roundRoles: () => [
      { liveRoles: async () => new Map([['F1', 2]]) },
      { liveRoles: async () => new Map([['F1', 1]]) },
      {
        liveRoles: async () => {
          throw new Error('round error');
        },
      },
      {
        liveRoles: async () => {
          throw 'plain error';
        },
      },
    ],
    obligations: {
      openAll: async () =>
        new Map([
          ['F1', [{ entry: 'gate:F1:x:y', ask: 'A1', ferret: 'lead', cardId: 'F1' }]],
          ['F2', []],
        ]),
    },
  });
  expect((await r.job.preview()).failed).toEqual([]);
  expect(r.warnings).toEqual(['a round-roles source failed: round error', 'a round-roles source failed: plain error']);
  expect(r.store.writes).toEqual([]);
});

test('wiring reads typed spend scopes, the project folder and the injected zone', async () => {
  const asked: unknown[] = [];
  const r = world([named('F1')], {
    config: () =>
      BoardConfigSchema.parse({
        work: { capacity: { machine: { usdPerDay: 5 }, projects: { [PROJECT]: { usdPerDay: 5 } } } },
      }),
    projects: () => ({ find: async () => ({ path: '/work/p' }) }) as never,
    usage: () => ({
      spentToday: async request => {
        asked.push(request);
        return { micros: 0, unpriced: 0 };
      },
    }),
  });
  expect((await r.job.preview()).spendUnread).toBeUndefined();
  expect(asked).toEqual([{ folders: ['/work/p'], tz: 'UTC' }, { tz: 'UTC' }]);
  const missing = workPlanner({ ...r.needs, projects: () => undefined });
  expect((await missing.preview()).spendUnread).toBe(true);
  const invalidProject = world([{ ...named('F1'), projectId: 'missing-project' as never }], {
    config: () => BoardConfigSchema.parse({ work: { capacity: { defaultProject: { usdPerDay: 5 } } } }),
    usage: r.needs.usage,
  });
  expect((await invalidProject.job.preview()).plan).toBeNull();
  const off = workPlanner({ ...r.needs, usage: () => undefined });
  expect((await off.preview()).spendUnread).toBe(true);
});

test('the wired job retains guarded stalls and resumes after the sweep', async () => {
  const r = world([named('F1'), named('F2')], {
    config: () => BoardConfigSchema.parse({ work: { capacity: { defaultProject: { maxRunning: 1 } } } }),
  });
  expect((await r.job.tick()).stalled).toEqual(['F2']);
  expect(r.store.cards.get('F2')?.work?.stage).toBe('stalled');
  const roomy = workPlanner({ ...r.needs, config: () => undefined });
  expect((await roomy.tick()).resumed).toEqual(['F2']);
  expect(r.store.cards.get('F2')?.work?.stage).toBe('work');
});
