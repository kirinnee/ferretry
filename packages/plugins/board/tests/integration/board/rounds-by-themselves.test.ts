/**
 * The board is the queue: the rounds of a make task the owner approved start by themselves as soon as nothing is in the way, on the real
 * board store and through the real planning tick. Only Loops, Ferrets and Asks are played.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import {
  type RoundsAnswer,
  type RoundsOrder,
  type RoundsTaker,
  type Task,
  type TaskId,
  type WorkBlock,
  workSpecOf,
} from '../../../contract/index.ts';
import { ROUNDS_START_BY_THEMSELVES } from '../../../daemon/lib/work/rounds-orders.ts';
import { workPlanner } from '../../../daemon/work-wiring.ts';
import { child, clock, disposeRigs, roster, stored, top, world } from '../../support/work-dispatch-world.ts';

afterEach(disposeRigs);

const YES = '2026-10-30T10:00:30.000Z';
const ROOM = { capacity: { machine: { maxRunning: 9 }, defaultProject: { maxRunning: 9 } } };

/** A make task at work whose plan (version 1) the owner approved. */
const approved = (id: string, work: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task => {
  const base = child(id, {}, {});
  const seq = (base.history.at(-1)?.seq ?? 0) + 1;
  const event = {
    seq,
    at: YES,
    actor: { kind: 'owner' },
    type: 'spec-approved',
    version: 1,
    via: 'owner',
    by: 'owner',
  };
  const spec = workSpecOf({
    version: 1,
    markdown: '## Goal\nMake it.\n',
    approved: { via: 'owner', at: YES, by: 'owner' },
  } as never);
  return child(
    id,
    { kind: 'make', spec, ...work },
    { history: [...base.history, event] as unknown as Task['history'], ...over },
  );
};

const play = async (
  tasks: readonly Task[],
  options: { readonly mode?: 'rounds' | 'on' | 'off'; readonly config?: object; readonly allowed?: boolean } = {},
) => {
  const ferrets = roster();
  const causes = new Map<string, unknown>();
  Object.assign(ferrets.ferrets, { causes: async (id: string) => causes.get(id) ?? { kind: 'absent' } });
  const w = await world(tasks, { dispatch: options.mode ?? 'rounds', ...ROOM, ...options.config }, ferrets);
  const seen = { orders: [] as RoundsOrder[], asked: [] as string[], answered: [] as string[] };
  const set = {
    since: '2026-10-30T10:00:00.000Z' as string | undefined,
    questions: new Map<string, number | undefined>(),
    paused: undefined as string | undefined,
    runs: new Set<string>(),
    /** The tasks whose rounds go on now, each with its live ferrets. */
    running: new Map<string, number>(),
    answer: (_order: RoundsOrder): RoundsAnswer => ({ said: 'started' }),
  };
  const rounds: RoundsTaker = {
    ran: async (task, version) => (set.runs.has(`${task}:${String(version)}`) ? 'had' : 'none'),
    weigh: async () => ({ ferrets: 2 }),
    start: async order => {
      seen.orders.push(order);
      const answer = set.answer(order);
      if (answer.said === 'started') {
        set.runs.add(`${order.task}:${String(order.version)}`);
        set.running.set(order.task, 2);
      }
      return answer;
    },
  };
  w.takers.push({
    order: async () => undefined,
    startFerrets: async (task: string) => set.running.get(task),
    rounds,
  } as never);
  w.sources.push({
    liveRoles: async () =>
      [...set.running].flatMap(([task, count]) =>
        Array.from({ length: count }, (_, each) => ({
          task,
          ferret: `${task}-${String(each)}`,
          project: tasks.find(row => row.id === task)?.projectId as string,
        })),
      ),
  } as never);
  const dispatch = {
    ...w.dispatch,
    rounds: {
      switched: {
        since: async () => set.since as never,
        follow: async (on: boolean, now: string) => {
          set.since = on ? (set.since ?? now) : undefined;
        },
      },
      asks: {
        ask: async (task: Task, version: number, _topic: unknown, why: string) =>
          void seen.asked.push(`${task.id}:${String(version)} ${why}`),
        answered: async (task: TaskId, version: number) => void seen.answered.push(`${task}:${String(version)}`),
      },
      questions: async (task: TaskId) => (set.questions.has(task) ? set.questions.get(task) : 0),
      paused: () => set.paused,
    },
  };
  const make = () => workPlanner(w.needs(), dispatch as never, ...(options.allowed === false ? [] : ([true] as const)));
  const planner = make();
  const started = (): string[] => seen.orders.map(order => order.task);
  const waits = async (id: string): Promise<string | undefined> =>
    (await planner.preview()).waits.find(each => each.task === id)?.why;
  const later = (ms: number): void => {
    clock.now = new Date(Date.parse(clock.now) + ms).toISOString();
  };
  return { ...w, planner, make, seen, set, started, waits, later, causes };
};

describe('the code keeps it off', () => {
  test('it is off, and as long as it is no setting, tick or time starts a round', async () => {
    expect(ROUNDS_START_BY_THEMSELVES).toBe(false);
    for (const mode of ['rounds', 'on'] as const) {
      const w = await play([top(), approved('F2')], { mode, allowed: false });
      for (let tick = 0; tick < 4; tick += 1) {
        await w.planner.tick();
        w.later(3_600_000);
      }
      expect(w.seen.orders).toEqual([]);
      expect((await stored(w.rig, 'F2'))?.work?.selfStart).toBeUndefined();
    }
  });

  test('switched off by the owner, nothing starts either', async () => {
    const w = await play([top(), approved('F2')], { mode: 'off' });
    await w.planner.tick();
    expect(w.seen.orders).toEqual([]);
    expect(w.set.since).toBeUndefined();
  });
});

describe('an approved task', () => {
  test('starts its rounds once, under its lead, and never again for the same version', async () => {
    const w = await play([top(), approved('F2')]);
    await w.planner.tick();
    const { projectId } = (await stored(w.rig, 'F2')) as Task;
    expect(w.seen.orders).toEqual([
      { key: 'work-rounds:F2:v1', task: 'F2', project: projectId, version: 1, lead: 'lead' },
    ]);
    expect((await stored(w.rig, 'F2'))?.work).toMatchObject({
      stage: 'work',
      selfStart: { ran: 1 },
      intent: { outcome: { kind: 'done' } },
    });
    // its rounds end, and the task is still at work: only a new version starts again
    w.set.running.clear();
    w.set.runs.clear();
    await w.planner.tick();
    await w.planner.tick();
    expect(w.started()).toEqual(['F2']);
    expect(await w.waits('F2')).toContain('a new version starts again');
  });

  test('starts also while its lead holds it', async () => {
    const w = await play([top(), approved('F2', {}, { assignee: 'lead' })]);
    await w.planner.tick();
    expect(w.started()).toEqual(['F2']);
  });

  test('starts from where a lack of room had put it', async () => {
    const w = await play([top(), approved('F2', { stage: 'stalled', resumeTo: 'work' })]);
    await w.planner.tick();
    await w.planner.tick();
    expect(w.started()).toEqual(['F2']);
    expect((await stored(w.rig, 'F2'))?.work?.stage).toBe('work');
  });

  test('a look at the plan says it and does nothing', async () => {
    const w = await play([top(), approved('F2')]);
    const report = await w.planner.preview();
    expect(report.dispatchMode).toBe('rounds');
    expect(report.intents).toEqual([{ task: 'F2', kind: 'rounds' }]);
    expect(w.seen.orders).toEqual([]);
    expect((await stored(w.rig, 'F2'))?.work?.intent).toBeUndefined();
  });

  test('no helper is started for any other task', async () => {
    const w = await play([top(), approved('F2'), child('F3')]);
    await w.planner.tick();
    expect(w.started()).toEqual(['F2']);
    expect(w.ferrets.calls.starts).toEqual([]);
  });
});

describe('what holds a start back, and lets it go by itself', () => {
  test('a question that is open, and one nobody could read', async () => {
    const w = await play([top(), approved('F2')]);
    w.set.questions.set('F2', 1);
    await w.planner.tick();
    expect(await w.waits('F2')).toBe('a question about it is open');
    w.set.questions.set('F2', undefined);
    await w.planner.tick();
    expect(w.started()).toEqual([]);
    w.set.questions.set('F2', 0);
    await w.planner.tick();
    expect(w.started()).toEqual(['F2']);
  });

  test('a task it waits for', async () => {
    const dependsOn = [{ task: { id: 'F3' }, until: 'done' }] as never;
    const w = await play([top(), approved('F2', {}, { dependsOn }), child('F3')]);
    await w.planner.tick();
    expect(w.started()).toEqual([]);
    expect(await w.waits('F2')).toBeString();
  });

  test('a yes given before it was switched on', async () => {
    const w = await play([top(), approved('F2')]);
    w.set.since = clock.now;
    await w.planner.tick();
    expect(w.started()).toEqual([]);
    expect(await w.waits('F2')).toContain('before starting by itself was switched on');
  });

  test('two tasks at once: the third starts when one ends, a start by hand counts', async () => {
    const w = await play([top(), approved('F2'), approved('F3'), approved('F4')]);
    await w.planner.tick();
    expect(w.started()).toHaveLength(2);
    await w.planner.tick();
    expect(w.started()).toHaveLength(2);
    const third = ['F2', 'F3', 'F4'].find(id => !w.started().includes(id)) as string;
    expect(await w.waits(third)).toContain('2 tasks at once');
    w.set.running.delete(w.started()[0] as string);
    await w.planner.tick();
    expect(w.started()).toContain(third);
  });

  test('places for its builder and its reviewer together, never one of them', async () => {
    const tight = { capacity: { machine: { maxRunning: 3 }, defaultProject: { maxRunning: 3 } } };
    const w = await play([top(), approved('F2'), approved('F3')], { config: tight });
    await w.planner.tick();
    expect(w.started()).toHaveLength(1);
  });
});

describe('what Loops says', () => {
  test('not now: it waits for the time, and takes no place meanwhile', async () => {
    const w = await play([top(), approved('F2')], { config: { roundsAtOnce: 1 } });
    w.set.answer = () => ({
      said: 'later',
      until: Date.parse(clock.now) + 3_600_000,
      why: 'the money of today is spent',
    });
    const before = (await stored(w.rig, 'F2'))?.history.length;
    await w.planner.tick();
    await w.planner.tick();
    expect(w.started()).toEqual(['F2']);
    expect(await w.waits('F2')).toBe('the money of today is spent');
    expect((await stored(w.rig, 'F2'))?.history.length).toBe(before as number);
    w.set.answer = () => ({ said: 'started' });
    w.later(3_600_001);
    await w.planner.tick();
    expect(w.started()).toEqual(['F2', 'F2']);
    expect((await stored(w.rig, 'F2'))?.work?.selfStart?.ran).toBe(1);
  });

  test('only with a yes: one question, and no second try', async () => {
    const w = await play([top(), approved('F2')]);
    w.set.answer = () => ({ said: 'needs-yes', why: 'it may cost more than was agreed' });
    for (let tick = 0; tick < 3; tick += 1) await w.planner.tick();
    expect(w.started()).toEqual(['F2']);
    expect(w.seen.asked).toEqual(['F2:1 it may cost more than was agreed']);
  });

  test('an answer that was lost after the start is found, never started again', async () => {
    const w = await play([top(), approved('F2')]);
    w.set.answer = order => {
      w.set.runs.add(`${order.task}:${String(order.version)}`);
      throw new Error('the answer was lost');
    };
    await w.planner.tick();
    await w.make().tick();
    expect(w.started()).toEqual(['F2']);
    expect((await stored(w.rig, 'F2'))?.work?.selfStart?.ran).toBe(1);
  });
});

describe('a lead that is stopped', () => {
  const stopped = async (actor: object) => {
    const w = await play([top(), approved('F2')]);
    w.ferrets.live.delete('lead');
    w.ferrets.ends.set('lead', 'stopped');
    w.causes.set('lead', { kind: 'read', causes: [{ act: 'stop', actor }] });
    return w;
  };

  test('is resumed once when another ferret tidied it up, and then the rounds start', async () => {
    const w = await stopped({ kind: 'ferret', ferret: 'other' });
    await w.planner.tick();
    await w.planner.tick();
    expect(w.ferrets.calls.resumes).toEqual(['lead']);
    expect(w.started()).toEqual(['F2']);
  });

  test('is never resumed a second time for the same yes', async () => {
    const w = await stopped({ kind: 'ferret', ferret: 'other' });
    w.set.answer = () => ({ said: 'later', until: 0, why: 'not now' });
    await w.planner.tick();
    await w.planner.tick();
    w.ferrets.live.delete('lead');
    w.later(3_600_000);
    await w.planner.tick();
    await w.planner.tick();
    expect(w.ferrets.calls.resumes).toEqual(['lead']);
    expect(w.seen.asked).toHaveLength(1);
  });

  test('stopped by the owner: asked about, and once it runs again the rounds start by themselves', async () => {
    const w = await stopped({ kind: 'owner' });
    await w.planner.tick();
    await w.planner.tick();
    expect(w.ferrets.calls.resumes).toEqual([]);
    expect(w.seen.asked).toEqual(['F2:1 you stopped its lead, so it is not started again without you']);
    w.ferrets.live.add('lead');
    await w.planner.tick();
    expect(w.started()).toEqual(['F2']);
    expect(w.seen.answered).toEqual(['F2:1']);
  });

  test('a login that may not run now: it waits, and its one resume is still there', async () => {
    const w = await stopped({ kind: 'plugin', id: 'usage' });
    w.set.paused = 'its budget of today is spent';
    const { get } = w.ferrets.ferrets;
    Object.assign(w.ferrets.ferrets, {
      get: async (id: string) => ({ ...(await get(id)), login: 'some-login' }),
    });
    await w.planner.tick();
    expect(w.ferrets.calls.resumes).toEqual([]);
    expect(await w.waits('F2')).toContain('its budget of today is spent');
    w.set.paused = undefined;
    w.later(3_600_000);
    await w.planner.tick();
    await w.planner.tick();
    expect(w.ferrets.calls.resumes).toEqual(['lead']);
    expect(w.started()).toEqual(['F2']);
  });
});
