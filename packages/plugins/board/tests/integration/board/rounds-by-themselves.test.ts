/**
 * The board is the queue: the rounds of a make task the owner approved start by themselves as soon as nothing is in the way, on the real
 * board store and through the real planning tick. Only Loops, Ferrets and Asks are played.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import {
  type BoardConfig,
  type RoundsAnswer,
  type RoundsOrder,
  type RoundsReady,
  type RoundsTaker,
  type Task,
  type TaskId,
  type WorkBlock,
  workSpecOf,
} from '../../../contract/index.ts';
import { type RoundsPick, RoundsPicks } from '../../../daemon/lib/work/rounds-choice.ts';
import { whoGoesOn, ROUNDS_START_BY_THEMSELVES } from '../../../daemon/lib/work/rounds-orders.ts';
import type { UnreadKept } from '../../../daemon/lib/work/rounds-unread.ts';
import { workPlanner } from '../../../daemon/work-wiring.ts';
import { NOW } from '../../support/board.ts';
import { roundsAgenda } from '../../support/rounds-agenda.ts';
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
  const { resume } = ferrets.ferrets;
  Object.assign(ferrets.ferrets, {
    causes: async (id: string) => causes.get(id) ?? { kind: 'absent' },
    // As Ferrets does it: nobody is started again before the line that says so is written.
    resume: async (id: string) => {
      const before = (causes.get(id) ?? { kind: 'absent' }) as {
        kind: string;
        causes?: readonly { act: string; actor: { kind: string } }[];
      };
      // The owner's stop holds until the owner starts it: everybody else is refused.
      if (before.causes?.findLast(each => each.actor.kind === 'owner')?.act === 'stop')
        return {
          ok: false,
          error: { code: 'refused', reason: 'you stopped this ferret: only you can start it again' },
        };
      if (before.kind === 'read' || before.kind === 'absent')
        causes.set(id, {
          kind: 'read',
          causes: [...(before.causes ?? []), { at: clock.now, act: 'revive', actor: { kind: 'plugin', id: 'board' } }],
        });
      return await resume(id);
    },
  });
  const w = await world(tasks, { dispatch: options.mode ?? 'rounds', ...ROOM, ...options.config }, ferrets);
  const seen = {
    stops: [] as string[],
    orders: [] as RoundsOrder[],
    may: [] as string[],
  };
  const set = {
    since: '2026-10-30T10:00:00.000Z' as string | undefined,
    questions: new Map<string, number | undefined>(),
    /** Since when something cannot be read, as the board keeps it. */
    unread: undefined as UnreadKept | undefined,
    paused: undefined as string | undefined,
    runs: new Set<string>(),
    /** The history of runs cannot be read. */
    unreadable: false,
    /** What else happens the moment the questions of a task are read. */
    onQuestions: (): void => undefined,
    askFails: 0,
    /** Whether a press on Start can count. */
    press: false,
    /** What happens the moment the owner is asked. */
    onAsk: async (): Promise<void> => undefined,
    /** What the owner turned the switch to since. */
    mode: undefined as 'off' | undefined,
    /** How many ferrets a task's rounds are; two when a test says nothing. */
    weights: new Map<string, number>(),
    /** The tasks whose rounds go on now, each with the ferrets it launches in all. */
    running: new Map<string, number>(),
    /** How many of those are live so far; all of them when a test says nothing. */
    alive: new Map<string, number>(),
    answer: (_order: RoundsOrder): RoundsAnswer => ({ said: 'started' }),
    ready: (): RoundsReady => ({ said: 'ready' }),
    /** What happens while the one who starts rounds makes a checkout, before it asks whether it may still. */
    meanwhile: (): void => undefined,
  };
  const agenda = roundsAgenda({
    press: () => set.press,
    raising: () => {
      if (set.askFails === 0) return;
      set.askFails -= 1;
      throw new Error('Asks is off');
    },
  });
  const rounds: RoundsTaker = {
    ran: async (task, version) =>
      set.unreadable ? 'unknown' : set.runs.has(`${task}:${String(version)}`) ? 'had' : 'none',
    weigh: async task => ({ ferrets: set.weights.get(task) ?? 2 }),
    ready: async () => set.ready(),
    start: async (order, still) => {
      seen.orders.push(order);
      set.meanwhile();
      const may = await still();
      seen.may.push(may.ok ? 'yes' : may.error);
      const answer = set.answer(order);
      if (answer.said === 'started') {
        set.runs.add(`${order.task}:${String(order.version)}`);
        set.running.set(order.task, 2);
      }
      return answer;
    },
  };
  w.takers.push({
    dispatch: async (order: { action: string; task: string }) => {
      seen.stops.push(`${order.action} ${order.task}`);
      return { taken: set.running.delete(order.task) };
    },
    startFerrets: async (task: string) => set.running.get(task),
    rounds,
  } as never);
  w.sources.push({
    liveRoles: async () =>
      [...set.running].flatMap(([task, count]) =>
        Array.from({ length: set.alive.get(task) ?? count }, (_, each) => ({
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
        unread: async () => set.unread,
        keepUnread: async (unread: typeof set.unread) => {
          set.unread = unread;
        },
      },
      asks: {
        ask: async (...asked: Parameters<typeof agenda.asks.ask>) => {
          await agenda.asks.ask(...asked);
          await set.onAsk();
        },
        closeOver: async (over: never) => await agenda.asks.closeOver(over),
        askUnread: async (...asked: Parameters<typeof agenda.asks.askUnread>) => await agenda.asks.askUnread(...asked),
        closeUnread: async (since: string) => await agenda.asks.closeUnread(since),
      },
      // As the board counts them: every open item that names the task, but not its own questions about rounds.
      questions: async ({ id }: Task) => {
        set.onQuestions();
        const own = await agenda.asks.open(id);
        const open = agenda.open().filter(each => each.asked.task === id && !own.has(each.id as never)).length;
        return set.questions.has(id) ? set.questions.get(id) : open;
      },
      paused: () => set.paused,
    },
  };
  const usage = () => ({ spentToday: async () => ({ micros: 0, unpriced: 0 }) }) as never;
  const config = (): BoardConfig => {
    const now = w.needs().config() as BoardConfig;
    return set.mode === undefined ? now : { ...now, work: { ...now.work, dispatch: set.mode } };
  };
  const make = () =>
    workPlanner(
      { ...w.needs(), usage, config },
      dispatch as never,
      ...(options.allowed === false ? [] : ([true] as const)),
    );
  const planner = make();
  const started = (): string[] => seen.orders.map(order => order.task);
  const waits = async (id: string): Promise<string | undefined> =>
    (await planner.preview()).waits.find(each => each.task === id)?.why;
  const later = (ms: number): void => {
    clock.now = new Date(Date.parse(clock.now) + ms).toISOString();
  };
  /** The owner's pick, applied as the answers feed does it. */
  const picks = new RoundsPicks(
    {
      store: w.rig.store,
      clock: { now: () => clock.now },
      valid: (task: Task) => task,
      actorOf: async () => ({ kind: 'owner' }),
    } as never,
    {
      write: async (id: TaskId, decide: never) => await w.rig.store.write(id, decide),
      afterWrite: async () => undefined,
    } as never,
  );
  const pick = async (said: RoundsPick, nth = 1, version = 1) => {
    const item = agenda.items.find(each => each.asked.nth === nth && each.asked.version === version);
    if (item?.state === 'open') item.state = 'answered';
    const asked = item?.asked ?? { task: 'F2' as TaskId, version, nth, about: 'lead' as const, code: 'warden' };
    return await picks.apply(asked, said, clock.now as never, { kind: 'owner' });
  };
  /** Every question the owner got so far: about what, and why. */
  const asked = (): string[] =>
    agenda.items.map(
      ({ asked: { task, version }, agenda: { context } }) =>
        `${task}:${String(version)} ${String(/Why: (.*)\.$/u.exec(context ?? '')?.[1])}`,
    );
  const about = (): string[] => agenda.items.map(each => each.asked.about);
  return { ...w, planner, make, seen, set, started, waits, later, causes, pick, agenda, asked, about };
};

const OLD = '2026-10-30T10:00:10.000Z';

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

describe('asked again right before a checkout and a start', () => {
  test('nothing changed: it may go on', async () => {
    const w = await play([top(), approved('F2')]);
    await w.planner.tick();
    expect(w.seen.may).toEqual(['yes']);
  });

  test('a question, a yes from before the switch, the switch itself, a run that is there: it may not, and why', async () => {
    const cases: readonly ((set: Awaited<ReturnType<typeof play>>['set']) => void)[] = [
      set => void set.questions.set('F2', 1),
      set => void set.questions.set('F2', undefined),
      set => {
        set.since = '2027-01-01T00:00:00.000Z';
      },
      set => {
        set.mode = 'off';
      },
      set => void set.runs.add('F2:1'),
      set => {
        set.unreadable = true;
      },
    ];
    for (const change of cases) {
      const w = await play([top(), approved('F2')]);
      w.set.meanwhile = () => change(w.set);
      await w.planner.tick();
      expect(w.seen.may).toHaveLength(1);
      expect(w.seen.may[0]).not.toBe('yes');
      expect(w.seen.may[0]?.length ?? 0).toBeGreaterThan(0);
    }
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
    // its rounds end, and the task is still at work: only a new version can start again
    w.set.running.clear();
    w.set.runs.clear();
    await w.planner.tick();
    await w.planner.tick();
    expect(w.started()).toEqual(['F2']);
    expect(await w.waits('F2')).toContain('a new version can start again');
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

  test('a question asked in the last moment, after everything was read once', async () => {
    const w = await play([top(), approved('F2')]);
    let looks = 0;
    w.set.onQuestions = () => {
      looks += 1;
      // the plan looks once, the order looks twice: the third is the last thing before the start
      if (looks === 3) w.set.questions.set('F2', 1);
    };
    await w.planner.tick();
    expect(looks).toBeGreaterThanOrEqual(3);
    expect(w.started()).toEqual([]);
  });

  test('a task it waits for', async () => {
    const dependsOn = [{ task: { id: 'F3' }, until: 'done' }] as never;
    const w = await play([top(), approved('F2', {}, { dependsOn }), child('F3')]);
    await w.planner.tick();
    expect(w.started()).toEqual([]);
    expect(await w.waits('F2')).toBeString();
  });

  test('a task it got to wait for while its order was out, a block on it, and a deadline that is over', async () => {
    const later = [{ task: { id: 'F3' }, until: 'done' }] as never;
    const w = await play([top(), approved('F2'), child('F3')]);
    w.set.answer = () => {
      throw new Error('Loops is off');
    };
    await w.planner.tick();
    expect(w.started()).toEqual(['F2']);
    const held = (await stored(w.rig, 'F2')) as Task;
    await w.rig.store.write('F2' as TaskId, async () => ({ task: { ...held, dependsOn: later }, result: null }));
    w.set.answer = () => ({ said: 'started' });
    w.later(3_600_000);
    await w.planner.tick();
    expect(w.started()).toEqual(['F2']);
    expect((await stored(w.rig, 'F2'))?.work?.intent?.outcome).toMatchObject({ kind: 'cancelled' });
    expect(await w.waits('F2')).toBe('something it depends on is not done yet');
  });

  test('a yes given before it was switched on', async () => {
    const w = await play([top(), approved('F2')]);
    w.set.since = clock.now;
    await w.planner.tick();
    expect(w.started()).toEqual([]);
    expect(await w.waits('F2')).toContain('older than the switch');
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

  test('a run whose task already failed still counts while its ferrets work', async () => {
    const w = await play([top(), approved('F2'), child('F5', { kind: 'make', stage: 'failed' })], {
      config: { roundsAtOnce: 1 },
    });
    w.set.running.set('F5', 1);
    w.ferrets.live.add('F5-0');
    await w.planner.tick();
    expect(w.started()).toEqual([]);
    w.set.running.delete('F5');
    w.ferrets.live.delete('F5-0');
    await w.planner.tick();
    expect(w.started()).toEqual(['F2']);
  });

  test('places for its builder and its reviewer together, never one of them', async () => {
    const tight = { capacity: { machine: { maxRunning: 3 }, defaultProject: { maxRunning: 3 } } };
    const w = await play([top(), approved('F2'), approved('F3')], { config: tight });
    await w.planner.tick();
    expect(w.started()).toHaveLength(1);
  });
});

describe('the places of each task', () => {
  test('are its own: one that needs two reviewers waits where one with one reviewer starts', async () => {
    const tight = { capacity: { machine: { maxRunning: 3 }, defaultProject: { maxRunning: 3 } } };
    const w = await play([top(), approved('F2'), approved('F3')], { config: tight });
    w.set.weights.set('F2', 4);
    await w.planner.tick();
    expect(w.started()).toEqual(['F3']);
    expect(await w.waits('F2')).toContain('capacity');
  });
});

describe('the money of the day', () => {
  test('is counted for every ferret a start launches, also for the helpers planned after it', async () => {
    // two dollars, half a dollar for each ferret: one start with four ferrets takes it all
    const config = {
      capacity: { machine: { maxRunning: 9, usdPerDay: 2 }, defaultProject: { maxRunning: 9 } },
    };
    const w = await play([top(), approved('F2'), child('F3')], { mode: 'on', config });
    w.set.weights.set('F2', 4);
    await w.planner.tick();
    expect(w.started()).toEqual(['F2']);
    expect(w.ferrets.calls.starts).toEqual([]);
    const less = { capacity: { machine: { maxRunning: 9, usdPerDay: 1.5 }, defaultProject: { maxRunning: 9 } } };
    const poor = await play([top(), approved('F2')], { config: less });
    poor.set.weights.set('F2', 4);
    await poor.planner.tick();
    expect(poor.started()).toEqual([]);
    expect(await poor.waits('F2')).toContain('spend limit');
  });
});

describe('a run that goes on', () => {
  test.each(['on', 'rounds', 'off'] as const)(
    'is left alone between two of its ferrets, also when every place is taken (dispatch: %s)',
    async mode => {
      const config = { capacity: { machine: { maxRunning: 2 }, defaultProject: { maxRunning: 2 } } };
      const tasks = [top(), approved('F2'), child('F3', {}, { assignee: 'h-8' }), child('F4', {}, { assignee: 'h-9' })];
      const w = await play(tasks, { mode, config });
      for (const each of ['h-8', 'h-9']) w.ferrets.live.add(each);
      w.set.running.set('F2', 2);
      w.set.alive.set('F2', 0);
      w.set.runs.add('F2:1');
      const out = await w.planner.tick();
      expect(out.stalled).toEqual([]);
      expect((await stored(w.rig, 'F2'))?.work?.stage).toBe('work');
      w.set.running.delete('F2');
      expect((await w.planner.tick()).stalled).toEqual(['F2']);
    },
  );

  test('its reviewers that are not live yet count as money at the next look too, until it ends', async () => {
    // half a dollar for each ferret: three of F2 and two of F3 are more than the day has
    const config = { capacity: { machine: { maxRunning: 9, usdPerDay: 1.9 }, defaultProject: { maxRunning: 9 } } };
    const w = await play([top(), approved('F2'), approved('F3')], { config });
    w.set.weights.set('F2', 3);
    w.set.running.set('F2', 3);
    w.set.alive.set('F2', 1);
    w.set.runs.add('F2:1');
    await w.planner.tick();
    await w.planner.tick();
    expect(w.started()).toEqual([]);
    expect(await w.waits('F3')).toContain('spend limit');
    w.set.running.delete('F2');
    await w.planner.tick();
    expect(w.started()).toEqual(['F3']);
  });

  test('is ordered to stop when its deadline passes, and no ferret that holds a task is touched', async () => {
    const w = await play([
      top(),
      approved('F2', { deadline: NOW }, { assignee: 'lead' }),
      child('F3', {}, { assignee: 'h-9' }),
    ]);
    w.ferrets.live.add('h-9');
    w.set.running.set('F2', 2);
    w.set.runs.add('F2:1');
    const out = await w.planner.tick();
    await w.planner.tick();
    expect(out.failed).toEqual(['F2']);
    expect(w.seen.stops).toEqual(['stop F2']);
    expect((await stored(w.rig, 'F2'))?.work?.intent?.outcome).toMatchObject({ kind: 'done' });
    expect(w.ferrets.calls.stops).toEqual([]);
    expect([...w.ferrets.live].sort()).toEqual(['h-9', 'lead']);
  });
});

describe('an order that is out', () => {
  test('finds its turn taken by a run somebody started by hand meanwhile: it ends, and says why it waits', async () => {
    const w = await play([top(), approved('F2'), approved('F3')], { config: { roundsAtOnce: 1 } });
    w.set.answer = () => {
      throw new Error('Loops is off');
    };
    await w.planner.tick();
    const [first] = w.started();
    const other = first === 'F2' ? 'F3' : 'F2';
    w.set.running.set(other, 2);
    w.set.runs.add(`${other}:1`);
    w.set.answer = () => ({ said: 'started' });
    w.later(3_600_000);
    await w.planner.tick();
    expect(w.started()).toEqual([first as string]);
    expect((await stored(w.rig, first as string))?.work?.intent?.outcome).toMatchObject({ kind: 'cancelled' });
    expect(await w.waits(first as string)).toContain('at once');
  });

  test('ends when the owner switches it off, and holds no place', async () => {
    const w = await play([top(), approved('F2')]);
    w.set.answer = () => {
      throw new Error('Loops is off');
    };
    await w.planner.tick();
    w.set.mode = 'off';
    w.later(3_600_000);
    await w.planner.tick();
    expect(w.started()).toEqual(['F2']);
    expect((await stored(w.rig, 'F2'))?.work?.intent?.outcome).toMatchObject({ kind: 'cancelled' });
  });
});

describe('a wait nobody can see the end of', () => {
  test('is told to the owner once after a day, and the rounds still start by themselves when it is over', async () => {
    const w = await play([top(), approved('F2')]);
    const away = 'the folder of its project is away';
    w.set.answer = () => ({ said: 'later', why: away });
    const hours = async (count: number): Promise<void> => {
      for (let hour = 0; hour < count; hour += 1) {
        await w.planner.tick();
        w.later(3_600_000);
      }
    };
    await hours(24);
    expect(w.asked()).toEqual([]);
    // the first time the agenda does not take it: it is told at the next look
    w.set.askFails = 1;
    await hours(72);
    expect(w.asked()).toEqual([`F2:1 ${away}, for a day now`]);
    expect(w.about()).toEqual(['start']);
    // the hour since the last look is over, so it is looked at once more before the plan is read
    await w.planner.tick();
    expect(await w.waits('F2')).toBe(away);
    w.later(3_600_000);
    w.set.answer = () => ({ said: 'started' });
    await w.planner.tick();
    expect((await stored(w.rig, 'F2'))?.work?.selfStart).toMatchObject({ ran: 1 });
    await w.planner.tick();
    expect(w.agenda.open()).toEqual([]);
  });

  test('is counted anew after something else held it back, and one with a time of its own is never told', async () => {
    const w = await play([top(), approved('F2')]);
    const open = { said: 'later', why: 'the folder of its project is away' } as const;
    for (let hour = 0; hour < 96; hour += 1) {
      const until = Date.parse(clock.now) + 600_000;
      w.set.answer = () => (hour % 20 === 0 ? { said: 'later', until, why: 'the money of today is spent' } : open);
      await w.planner.tick();
      w.later(3_600_000);
    }
    expect(w.asked()).toEqual([]);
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
    expect(w.asked()).toEqual(['F2:1 it may cost more than was agreed']);
  });

  test('it cannot be reached: five tries, then the question, also when the question fails first', async () => {
    const w = await play([top(), approved('F2')]);
    w.set.answer = () => {
      throw new Error('Loops is off');
    };
    w.set.askFails = 2;
    for (let tick = 0; tick < 10; tick += 1) {
      await w.planner.tick();
      w.later(3_600_000);
    }
    expect(w.started()).toHaveLength(5);
    expect(w.asked()).toEqual(['F2:1 its rounds could not be started']);
  });

  test('whether it had rounds cannot be read any more: its place is free for the next, and nothing starts blind', async () => {
    const w = await play([top(), approved('F2')]);
    let looks = 0;
    w.set.onQuestions = () => {
      looks += 1;
      if (looks === 2) w.set.unreadable = true;
    };
    await w.planner.tick();
    expect(w.started()).toEqual([]);
    expect((await stored(w.rig, 'F2'))?.work?.intent?.outcome).toMatchObject({ kind: 'refused', code: 'rounds-later' });
    expect(await w.waits('F2')).toContain('could not be read');
    w.set.unreadable = false;
    w.later(3_600_000);
    await w.planner.tick();
    expect(w.started()).toEqual(['F2']);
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
    w.causes.set('lead', { kind: 'read', causes: [{ at: OLD, act: 'stop', actor }] });
    return w;
  };

  test('is resumed once when another ferret tidied it up, and then the rounds start', async () => {
    const w = await stopped({ kind: 'ferret', ferret: 'other' });
    await w.planner.tick();
    await w.planner.tick();
    expect(w.ferrets.calls.resumes).toEqual(['lead']);
    expect(w.started()).toEqual(['F2']);
  });

  test('that said it is done after its plan is resumed, and nobody is asked', async () => {
    const w = await play([top(), approved('F2')]);
    w.ferrets.live.delete('lead');
    w.ferrets.ends.set('lead', 'completed');
    w.causes.set('lead', { kind: 'read', causes: [{ at: OLD, act: 'stop', actor: { kind: 'ferret', id: 'lead' } }] });
    await w.planner.tick();
    await w.planner.tick();
    expect(w.ferrets.calls.resumes).toEqual(['lead']);
    expect(w.started()).toEqual(['F2']);
    expect(w.asked()).toEqual([]);
  });

  test('that is gone for good: one item without a choice, and the task keeps saying the same reason', async () => {
    const w = await play([top(), approved('F2')]);
    w.ferrets.live.delete('lead');
    for (let tick = 0; tick < 3; tick += 1) await w.planner.tick();
    expect(w.about()).toEqual(['gone']);
    const why = w.asked()[0]?.replace('F2:1 ', '') as string;
    expect(await w.waits('F2')).toBe(why);
    const notes = (await stored(w.rig, 'F2'))?.history.filter(each => each.type === 'note') ?? [];
    expect(notes.map(each => each.text)).toEqual([why]);
    expect(w.ferrets.calls.resumes).toEqual([]);
  });

  test('that was left in its own terminal is asked about, once', async () => {
    const w = await play([top(), approved('F2')]);
    w.ferrets.live.delete('lead');
    w.ferrets.ends.set('lead', 'clean_exit');
    w.causes.set('lead', { kind: 'read', causes: [{ at: OLD, act: 'start', actor: { kind: 'owner' } }] });
    for (let tick = 0; tick < 3; tick += 1) await w.planner.tick();
    expect(w.ferrets.calls.resumes).toEqual([]);
    expect(w.asked()).toEqual(['F2:1 its ferret was closed in its own terminal, maybe by you, so it needs your word']);
  });

  test('two looks at the same moment resume it once', async () => {
    const w = await stopped({ kind: 'ferret', ferret: 'other' });
    await Promise.all([w.planner.tick(), w.make().tick()]);
    expect(w.ferrets.calls.resumes).toEqual(['lead']);
  });

  test('the owner stops it while it is about to be resumed: it stays stopped', async () => {
    const w = await stopped({ kind: 'ferret', ferret: 'other' });
    let looks = 0;
    w.set.onQuestions = () => {
      looks += 1;
      if (looks === 3)
        w.causes.set('lead', { kind: 'read', causes: [{ at: OLD, act: 'stop', actor: { kind: 'owner' } }] });
    };
    await w.planner.tick();
    await w.planner.tick();
    expect(w.ferrets.calls.resumes).toEqual([]);
    expect(w.asked()).toHaveLength(1);
  });

  test('takes a place of its own when it is started again', async () => {
    const w = await stopped({ kind: 'ferret', ferret: 'other' });
    const report = await w.planner.preview();
    expect(report.intents).toEqual([{ task: 'F2', kind: 'rounds' }]);
    const tight = { capacity: { machine: { maxRunning: 2 }, defaultProject: { maxRunning: 2 } } };
    const full = await play([top(), approved('F2')], { config: tight });
    full.ferrets.live.delete('lead');
    expect((await full.planner.preview()).intents).toEqual([]);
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
    expect(w.asked()).toHaveLength(1);
  });

  test('stopped by the owner: asked about, and once it runs again the rounds start by themselves', async () => {
    const w = await stopped({ kind: 'owner' });
    await w.planner.tick();
    await w.planner.tick();
    expect(w.ferrets.calls.resumes).toEqual([]);
    expect(w.asked()).toEqual(['F2:1 you stopped its ferret, so it is not started again without you']);
    w.ferrets.live.add('lead');
    await w.planner.tick();
    expect(w.started()).toEqual(['F2']);
    await w.planner.tick();
    expect(w.agenda.open()).toEqual([]);
  });

  test('stopped by its budget, and the day has too little left for it and its rounds: it stays stopped', async () => {
    const config = { capacity: { machine: { maxRunning: 9, usdPerDay: 1 }, defaultProject: { maxRunning: 9 } } };
    const w = await play([top(), approved('F2')], { config });
    w.ferrets.live.delete('lead');
    w.ferrets.ends.set('lead', 'stopped');
    w.causes.set('lead', { kind: 'read', causes: [{ at: OLD, act: 'stop', actor: { kind: 'plugin', id: 'usage' } }] });
    await w.planner.tick();
    await w.planner.tick();
    expect(w.ferrets.calls.resumes).toEqual([]);
    expect(w.asked()).toEqual([]);
    expect(await w.waits('F2')).toContain('spend limit');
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

describe('the owner’s own choice', () => {
  const braked = async (kind: 'warden' | 'owner' = 'warden') => {
    const w = await play([top(), approved('F2')]);
    w.ferrets.live.delete('lead');
    w.ferrets.ends.set('lead', 'stopped');
    w.causes.set('lead', { kind: 'read', causes: [{ at: OLD, act: 'stop', actor: { kind } }] });
    await w.planner.tick();
    expect(w.about()).toEqual(['own']);
    return w;
  };
  /** Its one resume did not hold: nobody stopped it, so somebody else may start it again. */
  const fell = async (onAsk?: (w: Awaited<ReturnType<typeof play>>) => Promise<void>) => {
    const w = await play([top(), approved('F2')]);
    const ended = { act: 'stop', actor: { kind: 'ferret', id: 'lead' } };
    w.ferrets.live.delete('lead');
    w.ferrets.ends.set('lead', 'completed');
    w.causes.set('lead', { kind: 'read', causes: [{ at: OLD, ...ended }] });
    w.set.answer = () => ({ said: 'later', until: 0, why: 'not now' });
    await w.planner.tick();
    await w.planner.tick();
    expect(w.ferrets.calls.resumes).toEqual(['lead']);
    const { causes } = w.causes.get('lead') as { causes: object[] };
    w.later(1000);
    w.causes.set('lead', { kind: 'read', causes: [...causes, { at: clock.now, ...ended }] });
    w.ferrets.live.delete('lead');
    w.set.answer = () => ({ said: 'started' });
    w.seen.orders.length = 0;
    w.later(3_600_000);
    if (onAsk !== undefined) w.set.onAsk = async () => await onAsk(w);
    await w.planner.tick();
    expect(w.about()).toEqual(['lead']);
    return w;
  };

  test('Start: their press, then its rounds; nobody else starts it, and the wait is no open end', async () => {
    const w = await play([top(), approved('F2')]);
    w.set.press = true;
    w.ferrets.live.delete('lead');
    w.ferrets.ends.set('lead', 'stopped');
    w.causes.set('lead', { kind: 'read', causes: [{ at: OLD, act: 'stop', actor: { kind: 'warden' } }] });
    await w.planner.tick();
    expect(w.agenda.items[0]?.agenda.rounds[0]?.action).toMatchObject({ options: [{ id: 'start' }, { id: 'leave' }] });
    await w.pick('start');
    await w.planner.tick();
    expect(await w.waits('F2')).toBe('its ferret is being started');
    w.causes.set('lead', { kind: 'read', causes: [{ at: clock.now, act: 'revive', actor: { kind: 'owner' } }] });
    w.ferrets.live.add('lead');
    w.later(300_001);
    await w.planner.tick();
    expect(w.started()).toEqual(['F2']);
    expect(w.ferrets.calls.resumes).toEqual([]);
    expect(w.asked()).toHaveLength(1);
  });

  test('Start, and it does not come up: asked again after ten minutes, once for each press', async () => {
    const w = await play([top(), approved('F2')]);
    w.set.press = true;
    w.ferrets.live.delete('lead');
    w.ferrets.ends.set('lead', 'stopped');
    w.causes.set('lead', { kind: 'read', causes: [{ at: OLD, act: 'stop', actor: { kind: 'owner' } }] });
    const minutes = async (count: number): Promise<void> => {
      for (let minute = 0; minute < count; minute += 1) {
        await w.planner.tick();
        w.later(60_000);
      }
    };
    await w.planner.tick();
    await w.pick('start');
    await minutes(9);
    expect(w.asked()).toHaveLength(1);
    await minutes(20);
    expect(w.asked()).toHaveLength(2);
    expect(w.asked()[1]).toContain('did not come up');
    await w.pick('start', 2);
    await minutes(30);
    expect(w.asked()).toHaveLength(3);
    expect(w.ferrets.calls.resumes).toEqual([]);
  });

  test('their own stop: no "Go on" that Ferrets would refuse; once they start it, the rounds follow', async () => {
    const w = await braked('owner');
    const [round] = w.agenda.items[0]?.agenda.rounds ?? [];
    expect(round?.action).toMatchObject({ type: 'choice', options: [{ id: 'mine' }, { id: 'leave' }] });
    expect(await w.pick('mine')).toBe('open');
    for (let tick = 0; tick < 5; tick += 1) {
      await w.planner.tick();
      w.later(600_000);
    }
    await w.planner.tick();
    expect(await w.waits('F2')).toBe('it waits for you to start its ferret');
    expect(w.asked()).toHaveLength(1);
    expect(w.started()).toEqual([]);
    w.causes.set('lead', { kind: 'read', causes: [{ at: clock.now, act: 'revive', actor: { kind: 'owner' } }] });
    w.ferrets.live.add('lead');
    w.later(600_000);
    await w.planner.tick();
    expect(w.started()).toEqual(['F2']);
    expect(w.ferrets.calls.resumes).toEqual([]);
  });

  test('they said they start it and did not: told once after a day, no more', async () => {
    const w = await braked('owner');
    await w.pick('mine');
    for (let hour = 0; hour < 72; hour += 1) {
      await w.planner.tick();
      w.later(3_600_000);
    }
    expect(w.about()).toEqual(['own', 'start']);
  });

  test('"Go on", and Ferrets refuses all the same: the next question offers no second one', async () => {
    const w = await fell();
    w.ferrets.refusals.set('lead', 'you stopped this ferret: only you can start it again');
    await w.pick('go-on');
    for (let tick = 0; tick < 4; tick += 1) await w.planner.tick();
    expect(w.about()).toEqual(['lead', 'own']);
    await w.pick('mine', 2);
    for (let tick = 0; tick < 4; tick += 1) await w.planner.tick();
    expect(w.about()).toEqual(['lead', 'own']);
    // the one of the yes, and the one of "Go on"
    expect(w.ferrets.calls.resumes).toHaveLength(2);
  });

  test('"Try again" says nothing about the ferret: a stop by the Warden since then is a question of its own', async () => {
    const w = await play([top(), approved('F2')]);
    w.set.answer = () => ({ said: 'refused', why: 'there is no second maker' });
    await w.planner.tick();
    expect(w.about()).toEqual(['start']);
    w.ferrets.live.delete('lead');
    w.ferrets.ends.set('lead', 'stopped');
    w.causes.set('lead', { kind: 'read', causes: [{ at: clock.now, act: 'stop', actor: { kind: 'warden' } }] });
    w.later(60_000);
    await w.pick('go-on');
    for (let tick = 0; tick < 3; tick += 1) await w.planner.tick();
    expect(w.ferrets.calls.resumes).toEqual([]);
    expect(w.about()).toEqual(['start', 'own']);
  });

  test('the same trouble with another amount in its words is no new question, whatever they write on the task meanwhile', async () => {
    const w = await play([top(), approved('F2')]);
    let spent = 0;
    w.set.answer = () => {
      spent += 1;
      return { said: 'needs-yes', why: `this task has spent $${String(spent)}.00 of its $5.00` };
    };
    for (let round = 0; round < 3; round += 1) {
      await w.planner.tick();
      w.later(60_000);
      await w.rig.store.write('F2' as TaskId, async current => {
        const task = current as Task;
        const seq = (task.history.at(-1)?.seq ?? 0) + 1;
        const note = { seq, at: clock.now, actor: { kind: 'owner' }, type: 'note', text: 'I look at it later.' };
        return { task: { ...task, history: [...task.history, note] } as unknown as Task, result: undefined };
      });
    }
    // it was asked of Loops each time, and of the owner once
    expect(spent).toBe(3);
    expect(w.asked()).toEqual(['F2:1 this task has spent $1.00 of its $5.00']);
    expect(w.agenda.open()).toHaveLength(1);
  });

  test('"Got it", and a ferret goes on writing on the task: the same question does not come back; the owner’s own word brings it', async () => {
    const w = await play([top(), approved('F2')]);
    w.ferrets.live.delete('lead');
    const write = async (kind: 'owner' | 'ferret'): Promise<void> => {
      w.later(600_000);
      await w.rig.store.write('F2' as TaskId, async current => {
        const task = current as Task;
        const seq = (task.history.at(-1)?.seq ?? 0) + 1;
        const note = {
          seq,
          at: clock.now,
          actor: kind === 'owner' ? { kind } : { kind, name: 'lanie-1', ferret: 'lanie-1' },
          type: 'note',
          text: 'It goes well.',
        };
        return { task: { ...task, history: [...task.history, note] } as unknown as Task, result: undefined };
      });
      await w.planner.tick();
      await w.planner.tick();
    };
    await w.planner.tick();
    w.agenda.shut(w.agenda.items[0]?.id as string, 'answered', clock.now);
    for (let note = 0; note < 4; note += 1) await write('ferret');
    expect(w.about()).toEqual(['gone']);
    expect(await w.waits('F2')).toContain('is gone');
    await write('owner');
    expect(w.about()).toEqual(['gone', 'gone']);
  });

  test('"Got it" picks nothing, and the next question still reaches them', async () => {
    const w = await play([top(), approved('F2')]);
    w.ferrets.live.delete('lead');
    await w.planner.tick();
    expect(w.about()).toEqual(['gone']);
    for (const item of w.agenda.items) item.state = 'answered';
    w.ferrets.live.add('lead');
    w.set.answer = () => ({ said: 'needs-yes', why: 'it may cost more than was agreed' });
    await w.planner.tick();
    await w.planner.tick();
    expect(w.about()).toEqual(['gone', 'start']);
    expect(w.agenda.open()).toHaveLength(1);
  });

  test('another reason closes the old question, so its words and buttons are never the wrong ones', async () => {
    const w = await play([top(), approved('F2')]);
    w.ferrets.live.delete('lead');
    await w.planner.tick();
    w.ferrets.live.add('lead');
    w.set.answer = () => ({ said: 'needs-yes', why: 'it may cost more than was agreed' });
    await w.planner.tick();
    await w.planner.tick();
    expect(w.agenda.open().map(each => each.asked.about)).toEqual(['start']);
  });

  test('a new version is not held back by the question about the old one, which is closed', async () => {
    const w = await play([top(), approved('F2')]);
    w.set.answer = () => ({ said: 'refused', why: 'there is no second maker' });
    await w.planner.tick();
    expect(w.agenda.open()).toHaveLength(1);
    w.set.answer = () => ({ said: 'started' });
    w.later(60_000);
    await w.rig.store.write('F2' as TaskId, async current => {
      const task = current as Task;
      const event = {
        seq: (task.history.at(-1)?.seq ?? 0) + 1,
        at: clock.now,
        actor: { kind: 'owner' },
        type: 'spec-approved',
        version: 2,
        via: 'owner',
        by: 'owner',
      };
      const spec = workSpecOf({
        version: 2,
        markdown: '## Goal\nMake it better.\n',
        approved: { via: 'owner', at: clock.now, by: 'owner' },
      } as never);
      const written = { ...task, history: [...task.history, event], work: { ...task.work, spec } } as unknown as Task;
      return { task: written, result: undefined };
    });
    await w.planner.tick();
    await w.planner.tick();
    expect(w.seen.orders.map(each => each.version)).toEqual([1, 2]);
    expect(w.agenda.open()).toEqual([]);
  });

  test('started by hand meanwhile, done, or the switch goes off: the question is closed by the next look', async () => {
    const ends: readonly ((w: Awaited<ReturnType<typeof braked>>) => Promise<void>)[] = [
      async w => void w.set.runs.add('F2:1'),
      async w => {
        w.set.mode = 'off';
      },
      async w => {
        await w.rig.store.write('F2' as TaskId, async current => {
          const task = current as Task;
          return { task: { ...task, work: { ...task.work, stage: 'done' } } as Task, result: undefined };
        });
      },
    ];
    for (const end of ends) {
      const w = await braked();
      await end(w);
      await w.planner.tick();
      expect(w.agenda.open()).toEqual([]);
    }
  });

  test('Go on: the same ferret runs again, then the rounds; the same answer twice is one', async () => {
    const w = await fell();
    expect(await w.pick('go-on')).toBe('open');
    expect(await w.pick('go-on')).toBe('answered');
    const { history } = (await stored(w.rig, 'F2')) as Task;
    expect(history.filter(each => each.type === 'note' && each.actor.kind === 'owner')).toHaveLength(1);
    await w.planner.tick();
    await w.planner.tick();
    expect(w.ferrets.calls.resumes).toEqual(['lead', 'lead']);
    expect(w.started()).toEqual(['F2']);
    expect(w.asked()).toHaveLength(1);
  });

  test('Go on answered in the very moment it was asked is not lost', async () => {
    const w = await fell(async each => void (await each.pick('go-on')));
    for (let tick = 0; tick < 3; tick += 1) await w.planner.tick();
    expect(w.ferrets.calls.resumes).toEqual(['lead', 'lead']);
    expect(w.started()).toEqual(['F2']);
  });

  test('Leave it: nothing starts, the task says so, and only a new version can', async () => {
    const w = await braked();
    await w.pick('leave');
    w.ferrets.live.add('lead');
    for (let tick = 0; tick < 3; tick += 1) await w.planner.tick();
    expect(w.started()).toEqual([]);
    expect(w.ferrets.calls.resumes).toEqual([]);
    expect(await w.waits('F2')).toContain('you chose to leave it');
  });

  test('stopped again after "Go on": it is asked about again, under a new name', async () => {
    const w = await braked();
    await w.pick('go-on');
    w.later(60_000);
    w.causes.set('lead', { kind: 'read', causes: [{ at: clock.now, act: 'stop', actor: { kind: 'owner' } }] });
    await w.planner.tick();
    expect(w.ferrets.calls.resumes).toEqual([]);
    expect(w.asked()).toHaveLength(2);
    // the old answer moves nothing any more, the new question takes its own
    expect(await w.pick('leave')).toBe('answered');
    expect(await w.pick('mine', 2)).toBe('open');
  });

  test('an answer for another version moves nothing', async () => {
    const w = await braked();
    expect(await w.pick('go-on', 1, 2)).toBe('over');
    expect((await stored(w.rig, 'F2'))?.work?.selfStart?.pick).toBeUndefined();
  });

  test('Try again after five tries: it is tried again, and places and questions still hold', async () => {
    const w = await play([top(), approved('F2')]);
    w.set.answer = () => {
      throw new Error('Loops is off');
    };
    for (let tick = 0; tick < 8; tick += 1) {
      await w.planner.tick();
      w.later(3_600_000);
    }
    expect(w.about()).toEqual(['start']);
    await w.pick('go-on');
    w.set.answer = () => ({ said: 'started' });
    w.set.questions.set('F2', 1);
    await w.planner.tick();
    expect(w.started()).toHaveLength(5);
    w.set.questions.set('F2', 0);
    await w.planner.tick();
    expect(w.started()).toHaveLength(6);
  });
});

describe('what the plan itself cannot read', () => {
  const hours = async (w: Awaited<ReturnType<typeof play>>, count: number): Promise<void> => {
    for (let hour = 0; hour < count; hour += 1) {
      await w.planner.tick();
      w.later(3_600_000);
    }
  };

  test('stands for a day: ONE item names every task that waits for it, and it is closed once it can be read again', async () => {
    const w = await play([top(), approved('F2'), approved('F3')]);
    w.set.unreadable = true;
    await hours(w, 24);
    expect(w.agenda.others).toEqual([]);
    await hours(w, 48);
    expect(w.agenda.others).toHaveLength(1);
    expect(w.agenda.others[0]?.agenda.context).toContain('&F2, &F3');
    expect(w.agenda.others[0]?.agenda.context).toContain('could not be read');
    expect(w.asked()).toEqual([]);
    w.set.unreadable = false;
    await w.planner.tick();
    await w.planner.tick();
    expect(w.agenda.others[0]?.state).toBe('archived');
    expect(w.set.unread).toBeUndefined();
    expect([...w.started()].sort()).toEqual(['F2', 'F3']);
  });

  test('a break in between begins the day anew, and what only waits is never told', async () => {
    const w = await play([top(), approved('F2')]);
    w.set.unreadable = true;
    await hours(w, 20);
    w.set.unreadable = false;
    w.set.questions.set('F2', 1);
    await hours(w, 30);
    w.set.questions.set('F2', undefined);
    await hours(w, 20);
    expect(w.agenda.others).toEqual([]);
    await hours(w, 6);
    expect(w.agenda.others).toHaveLength(1);
  });

  test('Asks is off when the day is over: it is told as soon as it can be', async () => {
    const w = await play([top(), approved('F2')]);
    w.set.unreadable = true;
    w.set.askFails = 3;
    await hours(w, 26);
    expect(w.agenda.others).toEqual([]);
    await hours(w, 4);
    expect(w.agenda.others).toHaveLength(1);
  });
});

describe('Loops is asked before a stopped ferret is woken', () => {
  test('not now: nobody is started again, and its one time is still there', async () => {
    const w = await play([top(), approved('F2')]);
    w.ferrets.live.delete('lead');
    w.ferrets.ends.set('lead', 'completed');
    w.causes.set('lead', {
      kind: 'read',
      causes: [{ at: OLD, act: 'stop', actor: { kind: 'ferret', id: 'lead' } }],
    });
    w.set.ready = () => ({
      said: 'later',
      until: Date.parse(clock.now) + 3_600_000,
      why: 'the money of today is spent',
    });
    await w.planner.tick();
    await w.planner.tick();
    expect(w.ferrets.calls.resumes).toEqual([]);
    expect((await stored(w.rig, 'F2'))?.work?.selfStart?.leadResumed).toBeUndefined();
    expect(await w.waits('F2')).toBe('the money of today is spent');
    w.set.ready = () => ({ said: 'ready' });
    w.later(3_600_001);
    await w.planner.tick();
    await w.planner.tick();
    expect(w.ferrets.calls.resumes).toEqual(['lead']);
    expect(w.started()).toEqual(['F2']);
    expect(w.asked()).toEqual([]);
  });
});

describe('who goes on after a yes', () => {
  const at = (dispatch: 'off' | 'rounds' | 'on', since: string | undefined = OLD) => ({ dispatch, since });

  test('a yes the start rule finds too old, or a task with others under it, is its ferret’s: nobody waits for the other', () => {
    const task = approved('F2');
    expect(Date.parse(YES)).toBeGreaterThan(Date.parse(OLD));
    for (const mode of ['rounds', 'on'] as const) {
      // the switch went on a moment ago and its time is not kept yet
      expect(whoGoesOn(task, { dispatch: mode }, true)).toBe('lead');
      expect(whoGoesOn(task, at(mode, YES), true)).toBe('lead');
      expect(whoGoesOn(task, { ...at(mode), parent: true }, true)).toBe('lead');
    }
  });

  const by = (task: Task, via: string): Task => ({
    ...task,
    history: task.history.map(each =>
      each.type === 'spec-approved' ? { ...each, actor: { kind: 'owner', via } } : each,
    ) as never,
  });

  test('the board only when it does so on this very yes; else its ferret', () => {
    const task = approved('F2');
    // the code keeps it off: its ferret goes on, whatever the settings say about rounds
    expect(whoGoesOn(task, at('rounds'))).toBe('lead');
    expect(whoGoesOn(task, at('on'))).toBe('board');
    expect(whoGoesOn(task, at('rounds'), true)).toBe('board');
    expect(whoGoesOn(task, at('off'), true)).toBe('lead');
    for (const mode of ['rounds', 'on'] as const)
      expect(whoGoesOn(by(task, 'admin-token'), at(mode), true)).toBe('lead');
    expect(whoGoesOn(child('F3'), at('rounds'), true)).toBe('lead');
    expect(whoGoesOn(child('F3'), at('on'), true)).toBe('board');
  });

  test('a yes that starts nothing is held, and only where the board would have started it', () => {
    const task = by(approved('F2'), 'limited-device');
    expect(whoGoesOn(task, at('on'))).toBe('held');
    expect(whoGoesOn(task, at('rounds'), true)).toBe('held');
    expect(whoGoesOn(task, at('rounds'))).toBe('lead');
    expect(whoGoesOn(task, at('off'), true)).toBe('lead');
    const other = by(approved('F4', { kind: 'act' }), 'limited-device');
    expect(whoGoesOn(other, at('on'), true)).toBe('held');
    expect(whoGoesOn(other, at('rounds'), true)).toBe('lead');
  });
});
