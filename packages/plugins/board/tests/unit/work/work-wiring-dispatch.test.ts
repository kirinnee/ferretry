import { expect, test } from 'bun:test';
import { BoardConfigSchema, type RoundRolesSource, type Task, type WorkBlock } from '../../../contract/index.ts';
import { boardTell, workPlanner, type WorkDispatchNeeds, type WorkPlannerNeeds } from '../../../daemon/work-wiring.ts';
import { MemoryBoardStore, MACHINE, PROJECT, lanes } from '../../support/board.ts';
import { TOPIC, workTask } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const LATER = '2026-10-30T10:01:00.000Z';
const named = (id: string, work: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task => ({
  ...workTask({ kind: 'find-out', triage: triage(), ...work }, over),
  id,
});

const world = (
  tasks: readonly Task[],
  extra: {
    live?: string[];
    projects?: WorkPlannerNeeds['projects'];
    takers?: WorkDispatchNeeds['takers'];
    roles?: readonly RoundRolesSource[];
    config?: unknown;
  } = {},
) => {
  const store = new MemoryBoardStore(tasks);
  const said = {
    starts: [] as unknown[][],
    resumes: [] as unknown[][],
    stops: [] as unknown[][],
    told: [] as unknown[][],
    focus: [] as unknown[][],
  };
  const needs: WorkPlannerNeeds = {
    store,
    kernel: {
      clock: { now: () => LATER },
      log: { warn: () => undefined },
      events: { publish: () => undefined },
    } as never,
    service: { laneSetsFor: async () => new Map([[PROJECT, lanes(PROJECT)]]) },
    obligations: { openAll: async () => new Map() },
    ferrets: { list: async () => [] },
    machineId: () => MACHINE,
    config: () => BoardConfigSchema.parse({ work: extra.config ?? {} }),
    usage: () => undefined,
    projects: extra.projects ?? (() => ({ find: async () => ({ path: '/work/p' }) }) as never),
    roundRoles: () => extra.roles ?? [],
    zone: 'UTC',
  };
  const dispatch: WorkDispatchNeeds = {
    ferrets: {
      list: async () => (extra.live ?? ['lead']).map(id => ({ id })) as never,
      start: async (...args: unknown[]) => (said.starts.push(args), { ok: true, value: 'h-1' }) as never,
      resume: async (...args: unknown[]) => (said.resumes.push(args), { ok: true, value: 'lead' }) as never,
      stop: async (...args: unknown[]) => void said.stops.push(args),
      // every ferret that is not live finished with its own `signal done`
      get: async (id: string) => ({ id, state: 'stopped', cause: { kind: 'completed' } }) as never,
    } as never,
    focus: async (...args) => void said.focus.push(args),
    tell: async (...args) => void said.told.push(args),
    takers: extra.takers ?? (() => []),
    bin: 'fy',
  };
  return { store, said, needs, dispatch, job: workPlanner({ ...needs, ferrets: dispatch.ferrets }, dispatch) };
};

const tree = () => [
  named('F1', { kind: 'make', stage: 'spec', topic: TOPIC }),
  named('F2', {}, { parent: { id: 'F1' } as never }),
];

test('the wired job starts a helper under the lead of the topic its TOP task carries, in the project folder', async () => {
  const r = world(tree());
  const out = await r.job.tick();
  expect(out.dispatch?.started).toEqual([{ task: 'F2', ferret: 'h-1' }]);
  const [request, origin, call] = r.said.starts[0] as [Record<string, unknown>, unknown, unknown];
  expect(request).toMatchObject({ folder: '/work/p', parent: 'lead', role: 'helper', by: 'board' });
  expect(origin).toEqual({ kind: 'agent', ferret: 'lead' });
  expect(call).toEqual({ requestId: 'work:F2:0' });
  expect(r.store.cards.get('F2')?.assignee).toBe('h-1');
  expect(r.said.focus).toEqual([['h-1', expect.objectContaining({ id: 'F2' })]]);
});

test('a helper that finished with its own signal done is read from Ferrets: the task goes to its lead, nothing starts', async () => {
  const r = world([
    named('F1', { kind: 'make', stage: 'spec', topic: TOPIC }),
    named('F2', {}, { parent: { id: 'F1' } as never, assignee: 'h-gone' }),
  ]);
  const out = await r.job.tick();
  expect(out.dispatch?.handedBack).toEqual([{ task: 'F2', why: 'finished' }]);
  expect(r.said.starts).toEqual([]);
  expect(r.said.told[0]?.[0]).toBe('lead');
});

test('a preview starts nothing', async () => {
  const r = world(tree());
  await r.job.preview();
  expect(r.said.starts).toEqual([]);
  expect(r.store.writes).toEqual([]);
});

test('a task whose tree carries no topic has no lead, so a helper is never started on it', async () => {
  const r = world([named('F2')]);
  const out = await r.job.tick();
  expect(r.said.starts).toEqual([]);
  expect(out.dispatch?.refused[0]?.why).toContain('always has a parent');
});

test('a parent that is gone, or loops back on itself, ends the topic walk with no lead', async () => {
  const gone = world([named('F2', {}, { parent: { id: 'F9' } as never })]);
  expect((await gone.job.tick()).dispatch?.refused[0]?.why).toContain('always has a parent');
  const loop = world([
    named('F1', {}, { parent: { id: 'F2' } as never }),
    named('F2', {}, { parent: { id: 'F1' } as never }),
  ]);
  await loop.job.tick();
  expect(loop.said.starts).toEqual([]);
});

test('a project with no folder here, a project that is no id, or no Projects at all gives nowhere to start', async () => {
  for (const projects of [() => ({ find: async () => undefined }) as never, () => undefined]) {
    const r = world(tree(), { projects });
    expect((await r.job.tick()).dispatch?.refused[0]?.why).toContain('project folder');
  }
  const odd = world([
    { ...tree()[0], projectId: 'not-a-project' as never } as Task,
    { ...tree()[1], projectId: 'not-a-project' as never } as Task,
  ]);
  const out = await odd.job.tick();
  expect(odd.said.starts).toEqual([]);
  expect(out.dispatch?.started).toEqual([]);
});

test('the takers are read afresh from the hook each time, and a make task is ordered instead of started', async () => {
  const orders: unknown[] = [];
  const r = world([named('F1', { kind: 'make', topic: TOPIC })], {
    takers: () => [{ dispatch: async order => (orders.push(order), { taken: true as const }) }],
  });
  const out = await r.job.tick();
  expect(orders).toHaveLength(1);
  expect(out.dispatch?.ordered).toEqual([{ task: 'F1', action: 'start' }]);
  expect(r.said.starts).toEqual([]);
});

test('a lead that is not running is resumed (an agent’s resume) to be given its parent task', async () => {
  const r = world(
    tree().map(task =>
      task.id === 'F1' ? ({ ...task, work: { ...task.work, stage: 'work' as const } } as Task) : task,
    ),
    { live: [] },
  );
  const out = await r.job.tick();
  expect(r.said.resumes).toEqual([
    ['lead', expect.stringContaining('gave you task &F1'), { origin: { kind: 'agent' } }],
  ]);
  expect(out.dispatch?.resumed).toEqual([{ task: 'F1', ferret: 'lead' }]);
});

test('a lead is told through the board’s own words, and a helper’s stop goes out as a polite stop', async () => {
  const r = world([
    ...tree().map(task =>
      task.id === 'F1' ? ({ ...task, work: { ...task.work, stage: 'work' as const } } as Task) : task,
    ),
  ]);
  await r.job.tick();
  expect(r.said.told[0]).toEqual(['lead', expect.stringContaining('gave you task &F1'), 'work-lead:work:F1:0']);
  await r.dispatch.ferrets.stop('h-1' as never, 'polite', 'why');
  expect(r.said.stops).toEqual([['h-1', 'polite', 'why']]);
});

test('an emergency waits while a round-roles source lists a live role of the make task it pauses, and starts once none is', async () => {
  const project = 'unfiled';
  let roles: { task: string; ferret: string; project: string }[] = [];
  const tasks = [
    ...tree(),
    named('F3', { kind: 'make' }, { parent: { id: 'F1' } as never }),
    named('F4', { emergency: true, priority: 'urgent' }, { parent: { id: 'F1' } as never }),
  ].filter(task => task.id !== 'F2');
  const r = world(tasks, {
    live: ['lead', 'r-1'],
    roles: [{ liveRoles: async () => roles as never }, { liveRoles: async () => [] }],
    config: { capacity: { defaultProject: { maxRunning: 1 }, machine: { maxRunning: 12 } } },
  });
  roles = [{ task: 'F3', ferret: 'r-1', project: r.store.cards.get('F3')?.projectId ?? project }];
  const waiting = await r.job.tick();
  expect(waiting.dispatch?.started).toEqual([]);
  expect(waiting.dispatch?.refused.some(each => each.task === 'F4' && each.why.includes('to stop'))).toBe(true);
  roles = [];
  const free = await r.job.tick();
  expect(free.dispatch?.started.map(each => each.task)).toEqual(['F4']);
});

test('a role the plan counted that is gone by the dispatch no longer keeps the emergency waiting', async () => {
  let reads = 0;
  const tasks = [
    ...tree().filter(task => task.id !== 'F2'),
    named('F3', { kind: 'make' }, { parent: { id: 'F1' } as never }),
    named('F4', { emergency: true, priority: 'urgent' }, { parent: { id: 'F1' } as never }),
  ];
  const r = world(tasks, {
    live: ['lead', 'r-1'],
    // the planner reads the role once; by the time the dispatch asks, the round has ended
    roles: [
      {
        liveRoles: async () => {
          reads += 1;
          return reads === 1 ? [{ task: 'F3', ferret: 'r-1', project: tasks[2]?.projectId ?? '' }] : [];
        },
      },
    ],
    config: { capacity: { defaultProject: { maxRunning: 1 }, machine: { maxRunning: 12 } } },
  });
  const out = await r.job.tick();
  expect(out.dispatch?.started.map(each => each.task)).toEqual(['F4']);
});

test('the wired planner asks the takers how many ferrets a start runs, and the plan reserves them all (D6)', async () => {
  const asked: string[] = [];
  const takers: WorkDispatchNeeds['takers'] = () => [
    { dispatch: async () => ({ taken: false, why: 'no', idle: true }) },
    {
      dispatch: async () => ({ taken: false, why: 'no', idle: true }),
      startFerrets: async task => (asked.push(task), task === 'F3' ? 4 : undefined),
    },
    { dispatch: async () => ({ taken: false, why: 'no', idle: true }), startFerrets: async () => 2 },
  ];
  const tasks = [
    ...tree().filter(task => task.id !== 'F2'),
    named('F3', { kind: 'make' }, { parent: { id: 'F1' } as never }),
  ];
  const r = world(tasks, {
    takers,
    config: { capacity: { defaultProject: { maxRunning: 3 }, machine: { maxRunning: 12 } } },
  });
  const out = await r.job.tick();
  // the heaviest taker's figure wins (4 here, over the project's 3), so the start is stalled and nothing is launched
  expect(asked).toEqual(['F3']);
  expect(out.dispatch?.started).toEqual([]);
  expect(out.plan?.assign.map(each => each.card)).not.toContain('F3');
});

test('what the board says to a ferret is sent through its messenger under a board key, so a resend is one message', async () => {
  const sent: [string, string, string][] = [];
  await boardTell({ send: async (ferret, message, key) => void sent.push([ferret, message, key]) })(
    'fy-1',
    'hello',
    'work-restart:F1',
  );
  expect(sent).toEqual([['fy-1', 'hello', 'board-work-restart:F1']]);
});
