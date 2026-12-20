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

const rows = (task: string, ...ferrets: string[]) => ferrets.map(ferret => ({ task, ferret, project: PROJECT }));
const SIX = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7'];
const CAP5 = BoardConfigSchema.parse({ work: { capacity: { defaultProject: { maxRunning: 5 } } } });

test('wiring counts each task’s live round ferrets once, from the roster it hands every source', async () => {
  const rosters: ReadonlySet<string>[] = [];
  const r = world(
    SIX.map(id => named(id)),
    {
      config: () => CAP5,
      ferrets: { list: async () => ['x', 'y', 'z'].map(id => ({ id })) as never },
      roundRoles: () => [
        {
          liveRoles: async roster => {
            rosters.push(roster);
            // z twice (one ferret is one role), 'gone' is not in the roster
            return [...rows('F1', 'x', 'y', 'x'), ...rows('F1', 'gone')];
          },
        },
        { liveRoles: async () => rows('F1', 'z') },
      ],
    },
  );
  const report = await r.job.preview();
  // F1's round runs x, y, z (3 of 5): F2..F7 are 6 ready tasks, 2 slots left
  expect(report.plan?.assign).toHaveLength(2);
  expect([...(rosters[0] ?? [])]).toEqual(['x', 'y', 'z']);
});

test.each([
  ['a source throws', () => Promise.reject(new Error('round error')), 'round error'],
  ['a source throws a bare value', () => Promise.reject('plain error'), 'plain error'],
  ['a row is no {task, ferret, project}', () => Promise.resolve([{ task: 'F1' }] as never), 'ferret'],
])('capacity is unknown when %s: nothing is planned, never a weight of one', async (_name, answer, why) => {
  const r = world([named('F1'), named('F2')], {
    ferrets: { list: async () => [{ id: 'a' }] as never },
    roundRoles: () => [{ liveRoles: answer }],
  });
  const report = await r.job.preview();
  expect(report.plan).toBeNull();
  expect(report.problem).toContain('round roles');
  expect(report.problem).toContain(why);
  expect(r.warnings.join('\n')).toContain(why);
  expect(r.store.writes).toEqual([]);
});

test('preview writes nothing and wiring reads asks through their port', async () => {
  const r = world([named('F1')], {
    config: () => undefined,
    machineId: () => undefined,
    ferrets: { list: async () => [{ id: 'a' }] as never },
    obligations: {
      openAll: async () =>
        new Map([
          ['F1', [{ entry: 'gate:F1:x:y', ask: 'A1', ferret: 'lead', cardId: 'F1' }]],
          ['F2', []],
        ]),
    },
  });
  expect((await r.job.preview()).failed).toEqual([]);
  expect(r.warnings).toEqual([]);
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

test('a round ferret of a task the board does not list holds its slot in the project the row names (r12 2)', async () => {
  const r = world([named('F1'), named('F2')], {
    config: () => CAP5,
    ferrets: { list: async () => ['x', 'y', 'z', 'w', 'v'].map(id => ({ id })) as never },
    // F9 is no task of this board (closed, archived or gone): its five round ferrets still occupy five slots
    roundRoles: () => [{ liveRoles: async () => rows('F9', 'x', 'y', 'z', 'w', 'v') }],
  });
  const report = await r.job.preview();
  expect(report.problem).toBeUndefined();
  expect(report.plan?.assign).toEqual([]);
  expect(report.stalled).toEqual(['F1', 'F2']);
});

test('the same ferret named by two sources and by an assignment is ONE slot, in the project and on the machine', async () => {
  const r = world([{ ...named('F1'), assignee: 'x' }, named('F2')], {
    config: () => BoardConfigSchema.parse({ work: { capacity: { defaultProject: { maxRunning: 2 } } } }),
    ferrets: { list: async () => [{ id: 'x' }] as never },
    roundRoles: () => [{ liveRoles: async () => rows('F1', 'x') }, { liveRoles: async () => rows('F9', 'x') }],
  });
  const report = await r.job.preview();
  expect(report.plan?.assign).toEqual([{ card: 'F2', to: 'helper' }]);
});
