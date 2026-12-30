import { expect, test } from 'bun:test';
import { BoardConfigSchema, type TaskCourse, type Task, type WorkBlock } from '../../../contract/index.ts';
import { boardTell, workPlanner, type WorkDispatchNeeds, type WorkPlannerNeeds } from '../../../daemon/work-wiring.ts';
import { MemoryBoardStore, MACHINE } from '../../support/board.ts';
import { APPROVED_SPEC, TOPIC, workTask } from '../../support/work.ts';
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
    roles?: readonly TaskCourse[];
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
    ferrets: { list: async () => [] },
    machineId: () => MACHINE,
    config: () => BoardConfigSchema.parse({ work: { dispatch: 'on', ...(extra.config as object | undefined) } }),
    usage: () => undefined,
    projects: extra.projects ?? (() => ({ find: async () => ({ path: '/work/p' }) }) as never),
    course: () => extra.roles ?? [],
    zone: 'UTC',
  };
  /** The start reservations Ferrets keeps for the board: a request id is one ferret, and a live roster says whether it still runs. */
  const reserved = new Map<string, string>();
  const dispatch: WorkDispatchNeeds = {
    ferrets: {
      reservationOf: async (key: string) =>
        reserved.has(key)
          ? {
              requestId: key,
              ferret: reserved.get(key) as string,
              state: (extra.live ?? ['lead']).includes(reserved.get(key) as string) ? 'launched' : 'gone',
            }
          : undefined,
      reservationsWith: async (prefix: string) =>
        [...reserved]
          .filter(([key]) => key.startsWith(prefix))
          .map(([key, ferret]) => ({ requestId: key, ferret, state: 'launched' as const })),
      list: async () => (extra.live ?? ['lead']).map(id => ({ id })) as never,
      start: async (...args: unknown[]) => {
        said.starts.push(args);
        reserved.set((args[2] as { requestId: string }).requestId, 'h-1');
        extra.live?.push('h-1');
        return { ok: true, value: 'h-1' } as never;
      },
      resume: async (...args: unknown[]) => {
        said.resumes.push(args);
        extra.live?.push('lead');
        return { ok: true, value: 'lead' } as never;
      },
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
  expect(request).toMatchObject({
    folder: '/work/p',
    parent: 'lead',
    role: 'helper',
    by: 'board',
    options: { card: 'F2' },
  });
  expect(origin).toEqual({ kind: 'agent', ferret: 'lead' });
  expect(call).toEqual({ requestId: 'work:F2:1' });
  expect(r.store.cards.get('F2')?.assignee).toBe('h-1');
  expect(r.said.focus).toEqual([['h-1', expect.objectContaining({ id: 'F2' })]]);
});

test('a helper that finished with its own signal done is read from Ferrets: the task goes to its lead, nothing starts', async () => {
  const r = world([
    named('F1', { kind: 'make', stage: 'spec', topic: TOPIC }),
    named('F2', {}, { parent: { id: 'F1' } as never, assignee: 'h-gone' }),
  ]);
  const out = await r.job.tick();
  expect(out.dispatch?.started).toEqual([]);
  expect(r.said.starts).toEqual([]);
  // the planner wrote the hand-back in its own chain: the task is parked, nobody's, with a note saying why (the lead reads it there)
  expect(r.store.cards.get('F2')?.assignee).toBeNull();
  expect(r.store.cards.get('F2')?.work?.stage).toBe('parked');
  expect(r.store.cards.get('F2')?.history.at(-1)).toMatchObject({ text: expect.stringContaining('finished') });
});

test('the wired switch: OFF (the default, and an absent file) starts nothing and still runs the sweep; ON starts', async () => {
  const sweep = [
    named('F1', { kind: 'make', stage: 'spec', topic: TOPIC }),
    named('F2', { deadline: '2026-10-30T10:00:00.000Z' }, { parent: { id: 'F1' } as never }),
    named('F3', {}, { parent: { id: 'F1' } as never }),
  ];
  for (const config of [{ dispatch: 'off' }, undefined]) {
    const r = world(sweep, { config: config ?? {} });
    // a machine with no board file has no config at all: the switch reads off
    const needs = config === undefined ? { ...r.needs, config: () => undefined } : r.needs;
    const job = workPlanner({ ...needs, ferrets: r.dispatch.ferrets }, r.dispatch);
    const out = await job.tick();
    expect(out.failed).toEqual(['F2']);
    expect(out.dispatchMode).toBe('off');
    expect(r.said.starts).toEqual([]);
    expect(r.said.stops).toEqual([]);
  }
  const on = world(sweep, { config: { dispatch: 'on' } });
  const started = await on.job.tick();
  expect(started.dispatchMode).toBe('on');
  expect(started.dispatch?.started).toEqual([{ task: 'F3', ferret: 'h-1' }]);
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
  // the plan reads it as unstartable (E6h): it waits with its reason and takes NO place, so startable work behind it is considered
  expect(out.plan?.assign).toEqual([]);
  expect(out.plan?.stalled).toEqual([
    { card: 'F2', code: 'start', why: expect.stringContaining('always has a parent') },
  ]);
});

test('a parent that is gone, or loops back on itself, ends the topic walk with no lead', async () => {
  const gone = world([named('F2', {}, { parent: { id: 'F9' } as never })]);
  expect((await gone.job.tick()).plan?.stalled[0]).toMatchObject({
    code: 'start',
    why: expect.stringContaining('always has a parent'),
  });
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
    expect((await r.job.tick()).plan?.stalled[0]).toMatchObject({
      code: 'start',
      why: expect.stringContaining('project folder'),
    });
  }
  const odd = world([
    { ...tree()[0], projectId: 'not-a-project' as never } as Task,
    { ...tree()[1], projectId: 'not-a-project' as never } as Task,
  ]);
  const out = await odd.job.tick();
  expect(odd.said.starts).toEqual([]);
  expect(out.dispatch?.started).toEqual([]);
});

test('the takers are read afresh from the hook each time, and a make task nobody holds is not started or ordered: its rounds are the lead’s own', async () => {
  const orders: unknown[] = [];
  const r = world([named('F1', { kind: 'make', topic: TOPIC })], {
    takers: () => [{ dispatch: async order => (orders.push(order), { taken: true as const }) }],
  });
  const out = await r.job.tick();
  expect(orders).toEqual([]);
  expect(out.dispatch?.ordered).toEqual([]);
  expect(r.said.starts).toEqual([]);
});

test('a lead that is not running is resumed (an agent’s resume) to be given its parent task', async () => {
  const r = world(
    tree().map(task =>
      task.id === 'F1'
        ? ({ ...task, work: { ...task.work, stage: 'work' as const, spec: APPROVED_SPEC } } as Task)
        : task,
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
      task.id === 'F1'
        ? ({ ...task, work: { ...task.work, stage: 'work' as const, spec: APPROVED_SPEC } } as Task)
        : task,
    ),
  ]);
  await r.job.tick();
  expect(r.said.told[0]).toEqual([
    'lead',
    expect.stringContaining('gave you task &F1'),
    'work-lead:F1:1',
    { task: 'F1', start: true },
  ]);
  await r.dispatch.ferrets.stop('h-1' as never, 'polite', 'why');
  expect(r.said.stops).toEqual([['h-1', 'polite', 'why']]);
});

test('a make task a helper holds is weighed by its taker every tick, so the roles it has not launched yet stay reserved (D6)', async () => {
  const asked: string[] = [];
  const tasks = [
    ...tree().filter(task => task.id !== 'F2'),
    named('F3', { kind: 'make' }, { parent: { id: 'F1' } as never, assignee: 'h-3' }),
    named('F4', {}, { parent: { id: 'F1' } as never }),
  ];
  const r = world(tasks, {
    live: ['lead', 'h-3'],
    takers: () => [
      { dispatch: async () => ({ taken: false, why: 'no' }), startFerrets: async task => (asked.push(task), 3) },
    ],
    config: { capacity: { defaultProject: { maxRunning: 3 }, machine: { maxRunning: 12 } } },
  });
  // F3 holds the cap of 3 (its helper and the two roles Loops has not launched yet): F4 is not started, on this tick or the next
  for (let tick = 0; tick < 2; tick += 1) {
    const out = await r.job.tick();
    expect(out.dispatch?.started).toEqual([]);
  }
  expect(asked).toEqual(['F3', 'F3']);
});

test('the wired planner asks the takers how many ferrets a task runs, and the plan reserves them all (D6)', async () => {
  const asked: string[] = [];
  const takers: WorkDispatchNeeds['takers'] = () => [
    { dispatch: async () => ({ taken: false, why: 'no' }) },
    {
      dispatch: async () => ({ taken: false, why: 'no' }),
      startFerrets: async task => (asked.push(task), task === 'F3' ? 4 : undefined),
    },
    { dispatch: async () => ({ taken: false, why: 'no' }), startFerrets: async () => 2 },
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
  // the heaviest taker's figure wins (4 here, over the project's 3), so the task is stalled and nothing is launched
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
