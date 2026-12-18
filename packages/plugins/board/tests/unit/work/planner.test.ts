import { describe, expect, test } from 'bun:test';
import { type Task, type WorkBlock, type WorkConfig, WorkConfigSchema } from '../../../contract/index.ts';
import type { SpentToday } from '../../../daemon/lib/work/to-scheduler.ts';
import { BoardError, BoardIndex, type WriteGuard } from '../../../daemon/lib/board/index.ts';
import { LaneSetUnavailableError } from '../../../daemon/lib/lanes/errors.ts';
import { type PlannerPorts, WorkPlanner } from '../../../daemon/lib/work/planner.ts';
import { lanes, MACHINE, NOW, OTHER_PROJECT, PROJECT } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const LATER = '2026-10-30T10:01:00.000Z';
const named = (name: string, work: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task => ({
  ...workTask({ triage: triage(), discovery: { outcome: null, assumptions: [] }, ...work }, over),
  id: name,
});

interface Rig {
  readonly planner: WorkPlanner;
  readonly tasks: Map<string, Task>;
  readonly warnings: string[];
  readonly changed: string[];
  readonly writes: string[];
  /** The guard each write call carried, in order. */
  readonly guards: WriteGuard[];
  readonly set: {
    work: WorkConfig;
    live: Set<string>;
    roles: Map<string, number>;
    spend: () => Promise<never> | undefined;
    /** The board's change counter now: the plan is read at it, and every commit (a test's own, a write's) bumps it. */
    revision: number;
    /** Runs ONCE at the start of the next write, before the task is read: a commit that races the plan (it bumps `revision` itself when it is one). */
    beforeWrite: (() => void) | undefined;
  };
  /** A commit by someone else: `change` edits the board and the counter moves, as every board commit moves it. */
  readonly commit: (change: () => void) => void;
}

const rig = (tasks: readonly Task[], work: unknown = {}, over: Partial<PlannerPorts> = {}): Rig => {
  const map = new Map(tasks.map(task => [task.id as string, task]));
  const warnings: string[] = [];
  const changed: string[] = [];
  const writes: string[] = [];
  const guards: WriteGuard[] = [];
  const set = {
    work: WorkConfigSchema.parse(work),
    live: new Set<string>(),
    roles: new Map<string, number>(),
    spend: (): Promise<never> | undefined => undefined,
    revision: 1,
    beforeWrite: undefined as (() => void) | undefined,
  };
  const ports: PlannerPorts = {
    // the open rows and nothing else: what a deadline fail is decided from
    candidates: async () => [...map.values()],
    board: async () => ({
      tasks: [...map.values()],
      index: new BoardIndex([...map.values()], MACHINE),
      revision: set.revision,
    }),
    laneSets: async () => new Map([[PROJECT, lanes(PROJECT)]]),
    // a COPY: the planner's snapshot must not move when the test changes the roster afterwards
    live: async () => new Set(set.live),
    roles: async () => set.roles,
    asks: async () => new Map(),
    spent: async () => ({ machineMicros: 1_000_000, byProjectMicros: new Map([[PROJECT, 1_000_000]]) }),
    work: () => set.work,
    write: async (id, decide, guard) => {
      writes.push(id);
      guards.push(guard);
      const hook = set.beforeWrite;
      set.beforeWrite = undefined;
      hook?.();
      const out = await decide(map.get(id));
      if (out.task === null) return out.result;
      // the store's own predicate: the board is still at the counter the decision read, or nothing is written
      if (guard.revision !== undefined && guard.revision !== set.revision)
        throw new BoardError('version-conflict', 'the board moved after the decision read it');
      map.set(id, out.task);
      set.revision += 1;
      guard.committed?.(set.revision);
      return out.result;
    },
    now: () => LATER,
    changed: list => changed.push(...list.map(task => task.id as string)),
    diagnostics: { warn: message => warnings.push(message) },
    ...over,
  };
  const commit = (change: () => void): void => {
    change();
    set.revision += 1;
  };
  return { planner: new WorkPlanner(ports), tasks: map, warnings, changed, writes, guards, set, commit };
};

const stageOf = (r: Rig, id: string): string | undefined => r.tasks.get(id)?.work?.stage;
const MOVED = { why: 'the board changed under it: it is planned again next tick' };

describe('the plan, as a reading', () => {
  test('previews who would start, and writes nothing', async () => {
    const r = rig([named('F1'), named('F2', { deadline: NOW })]);
    const report = await r.planner.preview();
    expect(report.plan?.assign).toEqual([{ card: 'F1', to: 'helper' }]);
    expect(report.plan?.failed).toEqual([{ card: 'F2', why: 'deadline passed' }]);
    expect(r.writes).toEqual([]);
    expect(stageOf(r, 'F2')).toBe('work');
    expect(report).toMatchObject({ at: LATER, failed: [], stalled: [], resumed: [], refused: [] });
  });

  test('starts nothing, even with room: assigned tasks stay where they are', async () => {
    const r = rig([named('F1')]);
    const report = await r.planner.tick();
    expect(report.plan?.assign).toEqual([{ card: 'F1', to: 'helper' }]);
    expect(r.writes).toEqual([]);
    expect(stageOf(r, 'F1')).toBe('work');
  });

  test('legacy tasks are not in the plan', async () => {
    const legacy = { ...named('F9'), work: undefined } as Task;
    const report = await rig([legacy]).planner.preview();
    expect(report.plan).toEqual({ assign: [], stalled: [], failed: [], preempt: [] });
  });
});

describe('a deadline passed: failed', () => {
  test('writes failed once, with the reason, and a second tick writes nothing', async () => {
    const r = rig([named('F1', { deadline: NOW })]);
    const first = await r.planner.tick();
    expect(first.failed).toEqual(['F1']);
    expect(stageOf(r, 'F1')).toBe('failed');
    expect(r.tasks.get('F1')?.history.at(-1)).toMatchObject({
      type: 'note',
      text: `failed: deadline passed (it was due ${NOW})`,
    });
    expect(r.changed).toEqual(['F1']);
    const second = await r.planner.tick();
    expect(second.failed).toEqual([]);
    expect(second.plan?.failed).toEqual([]);
    expect(r.changed).toEqual(['F1']);
  });

  test('a running task whose deadline passed fails too, and a stalled one', async () => {
    const r = rig([
      named('F1', { deadline: NOW }, { assignee: 'a' }),
      named('F2', { stage: 'stalled', resumeTo: 'work', deadline: NOW }),
    ]);
    r.set.live.add('a');
    const report = await r.planner.tick();
    expect([...report.failed].sort()).toEqual(['F1', 'F2']);
    expect(stageOf(r, 'F2')).toBe('failed');
  });

  test('a task not yet due is left alone', async () => {
    const r = rig([named('F1', { deadline: '2026-12-01T00:00:00.000Z' })]);
    expect((await r.planner.tick()).failed).toEqual([]);
  });
});

describe('over capacity: stalled, not failed', () => {
  const crowded = () => [named('F1'), named('F2'), named('F3')];

  test('stalls what does not fit, says why in a note, and keeps the order', async () => {
    const r = rig(crowded(), { capacity: { defaultProject: { maxRunning: 1 } } });
    const report = await r.planner.tick();
    expect(report.plan?.assign.map(each => each.card)).toEqual(['F1']);
    expect(report.stalled).toEqual(['F2', 'F3']);
    expect(stageOf(r, 'F2')).toBe('stalled');
    expect(r.tasks.get('F2')?.work?.resumeTo).toBe('work');
    expect(r.tasks.get('F2')?.history.at(-1)).toMatchObject({
      text: 'waiting for a slot: project is at capacity (1 of 1 running)',
    });
  });

  test('is idempotent: a second tick writes nothing and the tasks stay stalled', async () => {
    const r = rig(crowded(), { capacity: { defaultProject: { maxRunning: 1 } } });
    await r.planner.tick();
    const before = r.changed.length;
    const second = await r.planner.tick();
    expect(second.stalled).toEqual([]);
    expect(second.resumed).toEqual([]);
    expect(r.changed.length).toBe(before);
    expect(second.plan?.stalled.map(each => each.card)).toEqual(['F2', 'F3']);
  });

  test('a stalled task that now fits goes back to work', async () => {
    const r = rig(crowded(), { capacity: { defaultProject: { maxRunning: 1 } } });
    await r.planner.tick();
    r.set.work = WorkConfigSchema.parse({ capacity: { defaultProject: { maxRunning: 9 } } });
    const report = await r.planner.tick();
    expect(report.resumed).toEqual(['F2', 'F3']);
    expect(stageOf(r, 'F2')).toBe('work');
    expect(r.tasks.get('F2')?.work?.resumeTo).toBeUndefined();
  });

  test('a stalled task that is now blocked leaves stalled too: it waits for the block, not for a slot', async () => {
    const stalled = named(
      'F2',
      { stage: 'stalled', resumeTo: 'work' },
      {
        worldBlocks: [{ kind: 'someone-else', on: null, freedBy: 'outside-reply', since: NOW, note: 'vendor' }],
      },
    );
    const r = rig([stalled]);
    expect((await r.planner.tick()).resumed).toEqual(['F2']);
    expect(stageOf(r, 'F2')).toBe('work');
  });

  test('a weighted running task holds its ferrets: the cap is reached', async () => {
    const r = rig([named('F1', {}, { assignee: 'a' }), named('F2')], {
      capacity: { defaultProject: { maxRunning: 3 } },
    });
    r.set.live.add('a');
    r.set.roles.set('F1', 3);
    expect((await r.planner.tick()).stalled).toEqual(['F2']);
    r.set.roles.set('F1', 2);
    expect((await r.planner.tick()).resumed).toEqual(['F2']);
  });
});

describe('spend', () => {
  test('with no limit set, Usage is never asked and nothing stalls for money', async () => {
    let asked = 0;
    const r = rig(
      [named('F1')],
      {},
      {
        spent: async () => {
          asked += 1;
          return { machineMicros: 99_000_000, byProjectMicros: new Map() };
        },
      },
    );
    expect((await r.planner.tick()).stalled).toEqual([]);
    expect(asked).toBe(0);
  });

  test('only the scopes with a limit are asked for', async () => {
    const seen: unknown[] = [];
    const r = rig(
      [named('F1')],
      { capacity: { projects: { [PROJECT]: { usdPerDay: 5 } } } },
      {
        spent: async scopes => {
          seen.push(scopes);
          return { machineMicros: undefined, byProjectMicros: new Map([[PROJECT, 1_000_000]]) };
        },
      },
    );
    await r.planner.preview();
    expect(seen).toEqual([{ machine: false, projects: [PROJECT] }]);
    const machine = rig(
      [named('F1')],
      { capacity: { machine: { usdPerDay: 5 } } },
      {
        spent: async scopes => {
          seen.push(scopes);
          return { machineMicros: 1_000_000, byProjectMicros: new Map() };
        },
      },
    );
    await machine.planner.preview();
    expect(seen.at(-1)).toEqual({ machine: true, projects: [] });
  });

  test('over a project limit its tasks stall with the money reason', async () => {
    const r = rig(
      [named('F1')],
      { capacity: { projects: { [PROJECT]: { usdPerDay: 5 } } }, minCostUsd: 1 },
      {
        spent: async () => ({ machineMicros: undefined, byProjectMicros: new Map([[PROJECT, 4_500_000]]) }),
      },
    );
    const report = await r.planner.tick();
    expect(report.plan?.stalled).toEqual([{ card: 'F1', code: 'spend', why: 'spend limit: $5.50 of $5.00 today' }]);
    expect(r.tasks.get('F1')?.history.at(-1)).toMatchObject({
      text: 'waiting for a slot: spend limit: $5.50 of $5.00 today',
    });
  });

  test('when Usage cannot say, the plan is made without the figure and the report says so', async () => {
    const r = rig(
      [named('F1')],
      { capacity: { machine: { usdPerDay: 5 } } },
      {
        spent: async () => {
          throw new Error('usage is down');
        },
      },
    );
    const preview = await r.planner.preview();
    const tick = await r.planner.tick();
    expect(preview.spendUnread).toBe(true);
    expect(tick.spendUnread).toBe(true);
    expect(tick.plan?.assign).toEqual([{ card: 'F1', to: 'helper' }]);
    expect(r.warnings[0]).toBe("the planner could not read today's spend: usage is down");
  });

  test('a spend read that fails with something that is not an error is still said', async () => {
    const r = rig(
      [named('F1')],
      { capacity: { machine: { usdPerDay: 5 } } },
      {
        spent: async () => Promise.reject('plain text'),
      },
    );
    await r.planner.preview();
    expect(r.warnings[0]).toBe("the planner could not read today's spend: plain text");
  });
});

describe('a task that changed after the plan was made is judged again from its own row', () => {
  /** A rig whose plan sees `seen` while the stored row (what the write reads) is `stored`. */
  const stale = (seen: Task, stored: Task, work: unknown = {}) =>
    rig([stored], work, {
      board: async () => ({ tasks: [seen], index: new BoardIndex([seen], MACHINE), revision: 1 }),
    });

  test('a deadline postponed between the plan and the write is not failed', async () => {
    const seen = named('F1', { deadline: NOW });
    const stored = named('F1', { deadline: '2026-12-01T00:00:00.000Z' });
    const r = stale(seen, stored);
    const report = await r.planner.tick();
    expect(report.plan?.failed).toEqual([{ card: 'F1', why: 'deadline passed' }]);
    expect(report.failed).toEqual([]);
    expect(stageOf(r, 'F1')).toBe('work');
    expect(r.changed).toEqual([]);
  });

  test('a deadline that is gone, or still ahead of the clock when written, is not failed either', async () => {
    const seen = named('F1', { deadline: NOW });
    const removed = stale(seen, named('F1'));
    expect((await removed.planner.tick()).failed).toEqual([]);
    const ahead = rig([named('F1', { deadline: NOW })], {}, { now: () => '2020-01-01T00:00:00.000Z' });
    // the plan runs on the same clock, so nothing is late at all
    expect((await ahead.planner.tick()).failed).toEqual([]);
  });

  test('a deadline that stays late is still failed when written', async () => {
    const r = stale(named('F1', { deadline: NOW }), named('F1', { deadline: NOW }));
    expect((await r.planner.tick()).failed).toEqual(['F1']);
  });

  test('a task dropped, or finished, between the plan and the write is not failed', async () => {
    const seen = named('F1', { deadline: NOW });
    const dropped = stale(seen, { ...seen, dropped: { reason: 'no', at: NOW } as never });
    expect((await dropped.planner.tick()).failed).toEqual([]);
    for (const stage of ['done', 'built', 'spec'] as const) {
      const moved = stale(seen, named('F1', { deadline: NOW, stage }));
      expect((await moved.planner.tick()).failed).toEqual([]);
      expect(stageOf(moved, 'F1')).toBe(stage);
    }
  });

  test('a task dropped after the plan stops a stall: the board moved, so nothing is written and the pass is planned again', async () => {
    const crowded = { capacity: { defaultProject: { maxRunning: 1 } } };
    const r = rig([named('F1'), named('F2')], crowded);
    // F2 is dropped after the plan was read
    r.set.beforeWrite = () =>
      r.commit(() =>
        r.tasks.set('F2', { ...(r.tasks.get('F2') as Task), dropped: { reason: 'no', at: NOW } as never }),
      );
    const report = await r.planner.tick();
    expect(report.stalled).toEqual([]);
    expect(report.refused).toEqual([]);
    expect(stageOf(r, 'F2')).toBe('work');
    expect(r.tasks.get('F2')?.dropped).not.toBeNull();
    expect(r.writes).toEqual(['F2']);
  });

  test('a way back that moved after the plan stops the resume the same way', async () => {
    const r = rig([named('F3', { stage: 'stalled', resumeTo: 'work' })]);
    r.set.beforeWrite = () => r.commit(() => r.tasks.set('F3', named('F3', { stage: 'stalled', resumeTo: 'spec' })));
    const report = await r.planner.tick();
    expect(report.resumed).toEqual([]);
    expect(stageOf(r, 'F3')).toBe('stalled');
    expect(r.tasks.get('F3')?.work?.resumeTo).toBe('spec');
  });
});

describe('a spend that cannot be read keeps the last stall', () => {
  const MACHINE_LIMIT = { capacity: { machine: { usdPerDay: 1 } } };
  const spend =
    (state: { micros: number | 'down' }): PlannerPorts['spent'] =>
    async (): Promise<SpentToday> => {
      if (state.micros === 'down') throw new Error('usage is down');
      return { machineMicros: state.micros, byProjectMicros: new Map() };
    };

  test('an outage never clears a spend stall, and the report says spend is unknown', async () => {
    const state = { micros: 1_000_000 as number | 'down' };
    const r = rig([named('F1')], MACHINE_LIMIT, { spent: spend(state) });
    expect((await r.planner.tick()).stalled).toEqual(['F1']);
    state.micros = 'down';
    const down = await r.planner.tick();
    expect(down).toMatchObject({ spendUnread: true, kept: ['F1'], resumed: [] });
    expect(stageOf(r, 'F1')).toBe('stalled');
    state.micros = 1_000_000;
    const back = await r.planner.tick();
    expect(back).toMatchObject({ kept: [], resumed: [], stalled: [] });
    expect(stageOf(r, 'F1')).toBe('stalled');
  });

  test('a stall IS cleared when the spend is read and has room', async () => {
    const state = { micros: 1_000_000 as number | 'down' };
    const r = rig([named('F1')], MACHINE_LIMIT, { spent: spend(state) });
    await r.planner.tick();
    state.micros = 0;
    expect((await r.planner.tick()).resumed).toEqual(['F1']);
  });

  test('only a task a limit applies to is kept: another project without one still goes back', async () => {
    const r = rig(
      [
        named('F1', { stage: 'stalled', resumeTo: 'work' }),
        named('F2', { stage: 'stalled', resumeTo: 'work' }, { projectId: OTHER_PROJECT }),
      ],
      { capacity: { projects: { [PROJECT]: { usdPerDay: 5 } } } },
      { spent: spend({ micros: 'down' }) },
    );
    const report = await r.planner.tick();
    expect(report.kept).toEqual(['F1']);
    expect(report.resumed).toEqual(['F2']);
  });

  test('deadlines and capacity are still decided while the spend is unknown', async () => {
    const r = rig(
      [named('F1', { deadline: NOW }), named('F2'), named('F3')],
      { capacity: { machine: { usdPerDay: 1 }, defaultProject: { maxRunning: 1 } } },
      { spent: spend({ micros: 'down' }) },
    );
    const report = await r.planner.tick();
    expect(report).toMatchObject({ spendUnread: true, failed: ['F1'], stalled: ['F3'] });
  });
});

describe('money is whole micros: exactly at the limit is not over it', () => {
  test('three tasks of $0.10 fit under a $0.30 limit with nothing spent', async () => {
    const r = rig(
      [named('F1'), named('F2'), named('F3')],
      { capacity: { machine: { usdPerDay: 0.3 } }, minCostUsd: 0.1 },
      { spent: async () => ({ machineMicros: 0, byProjectMicros: new Map() }) },
    );
    const report = await r.planner.tick();
    expect(report.plan?.assign.map(each => each.card)).toEqual(['F1', 'F2', 'F3']);
    expect(report.stalled).toEqual([]);
  });

  test('one micro already spent stalls the third', async () => {
    const r = rig(
      [named('F1'), named('F2'), named('F3')],
      { capacity: { machine: { usdPerDay: 0.3 } }, minCostUsd: 0.1 },
      { spent: async () => ({ machineMicros: 1, byProjectMicros: new Map() }) },
    );
    expect((await r.planner.tick()).stalled).toEqual(['F3']);
  });
});

describe('a failed task whose ferret is still live keeps its slot', () => {
  const capOne = { capacity: { defaultProject: { maxRunning: 1 }, machine: { maxRunning: 1 } } };

  test('the next task waits until that ferret stops, whatever the stage says', async () => {
    const r = rig([named('F1', { stage: 'failed' }, { assignee: 'a' }), named('F2')], capOne);
    r.set.live.add('a');
    const held = await r.planner.tick();
    expect(held.stalled).toEqual(['F2']);
    expect((await r.planner.tick()).stalled).toEqual([]);
    expect(stageOf(r, 'F2')).toBe('stalled');
    r.set.live.delete('a');
    const freed = await r.planner.tick();
    expect(freed.resumed).toEqual(['F2']);
  });
});

describe("a stall another phase owns is not this job's to clear", () => {
  test('a task stalled on its way back to spec is left stalled', async () => {
    const r = rig([named('F1', { stage: 'stalled', resumeTo: 'spec' })]);
    expect((await r.planner.tick()).resumed).toEqual([]);
    expect(stageOf(r, 'F1')).toBe('stalled');
  });
});

describe('what cannot be planned or written is said, never thrown', () => {
  test('a board that cannot be read as a schedule gives no plan and the reason', async () => {
    const dup = named('F1');
    const r = rig(
      [dup],
      {},
      { board: async () => ({ tasks: [dup, dup], index: new BoardIndex([dup], MACHINE), revision: 1 }) },
    );
    const preview = await r.planner.preview();
    const tick = await r.planner.tick();
    for (const report of [preview, tick])
      expect(report).toMatchObject({ plan: null, problem: 'duplicate task id F1', failed: [] });
  });

  test('a task with no triage record is refused with the reason, and the others are still written', async () => {
    const r = rig([
      { ...named('F1', { deadline: NOW }), work: { kind: 'make', stage: 'work', deadline: NOW } },
      named('F2', { deadline: NOW }),
    ]);
    const report = await r.planner.tick();
    expect(report.failed).toEqual(['F2']);
    expect(report.refused).toEqual([{ task: 'F1', why: 'it has no triage record to read its moves from' }]);
  });

  test('a write that throws is said once and the others go on', async () => {
    const r = rig(
      [named('F1', { deadline: NOW }), named('F2', { deadline: NOW })],
      {},
      {
        write: async id => {
          if (id === 'F1') throw new Error('database is locked');
          return 'same';
        },
      },
    );
    const report = await r.planner.tick();
    expect(report.refused).toEqual([{ task: 'F1', why: 'it could not be written' }]);
    expect(r.warnings).toEqual(['the planner could not write &F1: database is locked']);
  });

  test('a write that throws something that is not an error is still said', async () => {
    const r = rig([named('F1', { deadline: NOW })], {}, { write: async () => Promise.reject('plain') });
    await r.planner.tick();
    expect(r.warnings).toEqual(['the planner could not write &F1: plain']);
  });

  test('a task that changed under the plan is judged again from where it is now', async () => {
    const r = rig(
      [named('F1', { deadline: NOW })],
      {},
      {
        write: async (_id, decide) => {
          // the task moved on between the plan and the write: it is done
          const out = await decide(named('F1', { stage: 'done', deadline: NOW }));
          return out.result;
        },
      },
    );
    const report = await r.planner.tick();
    // it is not the task the plan saw, so the plan's decision is dropped silently and the next tick plans afresh
    expect(report.failed).toEqual([]);
    expect(report.refused).toEqual([]);
  });

  test('a task that is gone, or became a legacy task, under the plan is left', async () => {
    const gone = rig(
      [named('F1', { deadline: NOW })],
      {},
      { write: async (_id, decide) => (await decide(undefined)).result },
    );
    expect((await gone.planner.tick()).failed).toEqual([]);
    const legacy = rig(
      [named('F1', { deadline: NOW })],
      {},
      {
        write: async (_id, decide) => (await decide({ ...named('F1'), work: undefined } as Task)).result,
      },
    );
    expect((await legacy.planner.tick()).failed).toEqual([]);
  });
});

describe('ONE RULE for capacity: a slot is held by every live ferret on a task of the project, whatever its stage', () => {
  const capOne = { capacity: { defaultProject: { maxRunning: 1 }, machine: { maxRunning: 1 } } };

  test('a ferret started on a stalled task keeps its slot: the other task is not assigned (the tick-2 probe)', async () => {
    const r = rig([named('F1'), named('F2')], capOne);
    const first = await r.planner.tick();
    expect(first.plan?.assign).toEqual([{ card: 'F1', to: 'helper' }]);
    expect(first.stalled).toEqual(['F2']);
    // a person starts ferret b on the stalled F2: nothing in E5 stops that
    r.tasks.set('F2', { ...(r.tasks.get('F2') as Task), assignee: 'b' });
    r.set.live.add('b');
    const second = await r.planner.tick();
    expect(second.plan?.assign).toEqual([]);
    expect(second.plan?.stalled.map(each => each.card)).toEqual(['F1']);
    // F2 is running, not waiting: it goes back to work in the same tick, and F1 is the one that waits
    expect(second.resumed).toEqual(['F2']);
    expect(stageOf(r, 'F2')).toBe('work');
    expect(second.stalled).toEqual(['F1']);
    expect(stageOf(r, 'F1')).toBe('stalled');
  });

  test('a ferret started between the plan and the write stops a stall from landing on its task: the board moved, so it is planned again', async () => {
    const r = rig([named('F1', {}, { assignee: 'a' }), named('F2')], capOne);
    r.set.live.add('a');
    // a person starts ferret b on F2 after the plan was read: the row changes (a board commit) and b is live
    r.set.beforeWrite = () =>
      r.commit(() => {
        r.tasks.set('F2', { ...(r.tasks.get('F2') as Task), assignee: 'b' });
        r.set.live.add('b');
      });
    const report = await r.planner.tick();
    expect(report.stalled).toEqual([]);
    expect(report.refused).toEqual([]);
    expect(stageOf(r, 'F2')).toBe('work');
  });

  test('a ferret started on an overdue task after the plan does not stop its fail: a running task fails whatever it waits on', async () => {
    const r = rig([named('F1', { deadline: NOW })]);
    r.set.beforeWrite = () =>
      r.commit(() => {
        r.tasks.set('F1', { ...(r.tasks.get('F1') as Task), assignee: 'b' });
        r.set.live.add('b');
      });
    const report = await r.planner.tick();
    expect(report.failed).toEqual(['F1']);
    expect(stageOf(r, 'F1')).toBe('failed');
  });

  test('a live ferret on a spec, a built task or a finished one holds its slot too', async () => {
    for (const stage of ['spec', 'built', 'done', 'failed', 'superseded'] as const) {
      const r = rig([named('H', { stage }, { assignee: 'a' }), named('F2')], capOne);
      r.set.live.add('a');
      const report = await r.planner.tick();
      expect({ stage, assign: report.plan?.assign }).toEqual({ stage, assign: [] });
      expect(report.stalled).toEqual(['F2']);
    }
  });

  test('assigned plus live never exceeds a cap, whatever the stages and who is live', async () => {
    // A small deterministic generator: the same boards every run, no clock.
    let seed = 7;
    const next = (to: number): number => {
      seed = (seed * 48271) % 2_147_483_647;
      return seed % to;
    };
    const stages: readonly Partial<WorkBlock>[] = [
      { stage: 'work' },
      { stage: 'stalled', resumeTo: 'work' },
      { stage: 'failed' },
      { stage: 'superseded' },
      { stage: 'spec' },
      { stage: 'built' },
      { stage: 'done' },
    ];
    for (let round = 0; round < 150; round += 1) {
      const cap = 1 + next(3);
      const count = 2 + next(7);
      const live = new Set<string>();
      const pool = 1 + next(count);
      const tasks = Array.from({ length: count }, (_, index) => {
        // fewer ferrets than tasks: one ferret is often assigned several tasks, and must hold one slot
        const ferret = `f${next(pool)}`;
        const held = next(3) === 0;
        if (held) live.add(ferret);
        const dropped = next(8) === 0 ? { dropped: { reason: 'no', at: NOW } as never } : {};
        return named(`T${index}`, stages[next(stages.length)]!, { assignee: held ? ferret : null, ...dropped });
      });
      const r = rig(tasks, { capacity: { defaultProject: { maxRunning: cap }, machine: { maxRunning: cap } } });
      for (const ferret of live) r.set.live.add(ferret);
      const holding = new Set(
        tasks.flatMap(task => (task.assignee !== null && live.has(task.assignee) ? [task.assignee] : [])),
      ).size;
      const report = await r.planner.tick();
      const assigned = report.plan?.assign.length ?? 0;
      // every distinct live ferret counts once; a plan may add only up to what is left (and nothing when it is already full)
      expect({ round, over: assigned > 0 && holding + assigned > cap }).toEqual({ round, over: false });
    }
  });
});

describe('a spend scope that cannot be read is judged on its own', () => {
  const both = { capacity: { machine: { usdPerDay: 1 }, projects: { [PROJECT]: { usdPerDay: 1 } } } };
  const stalled = (project: string) =>
    named(project === PROJECT ? 'F1' : 'F2', { stage: 'stalled', resumeTo: 'work' }, { projectId: project });
  const read =
    (unread: { machine: boolean; projects: Set<string> }): PlannerPorts['spent'] =>
    async () => ({
      machineMicros: unread.machine ? undefined : 0,
      byProjectMicros: new Map(),
      unread,
    });

  test('only the machine unread keeps the stalls the machine limit applies to, and the project one reads its own figure', async () => {
    const r = rig([stalled(PROJECT)], both, { spent: read({ machine: true, projects: new Set() }) });
    const report = await r.planner.tick();
    expect(report).toMatchObject({ spendUnread: true, kept: ['F1'], resumed: [] });
    expect(r.warnings).toEqual(["the planner could not read today's spend for: the machine"]);
  });

  test('only a project unread keeps that project, and a task the machine limit alone applies to goes back', async () => {
    const r = rig(
      [stalled(PROJECT), stalled(OTHER_PROJECT)],
      { capacity: { projects: { [PROJECT]: { usdPerDay: 1 } } } },
      { spent: read({ machine: false, projects: new Set([PROJECT]) }) },
    );
    const report = await r.planner.tick();
    expect(report.kept).toEqual(['F1']);
    expect(report.resumed).toEqual(['F2']);
    expect(r.warnings).toEqual([`the planner could not read today's spend for: ${PROJECT}`]);
  });

  test('a machine unread keeps no task of a project when no machine limit is set (only projects ask)', async () => {
    const r = rig(
      [stalled(PROJECT)],
      { capacity: { projects: { [PROJECT]: { usdPerDay: 1 } } } },
      {
        spent: read({ machine: true, projects: new Set() }),
      },
    );
    const report = await r.planner.tick();
    expect(report.kept).toEqual([]);
    expect(report.resumed).toEqual(['F1']);
  });

  test('a read that fails whole leaves every scope asked for unread', async () => {
    const r = rig([stalled(PROJECT)], both, {
      spent: async () => {
        throw new Error('Usage is off');
      },
    });
    expect(await r.planner.tick()).toMatchObject({ spendUnread: true, kept: ['F1'] });
  });

  test('a read that names no scope unread is a clean read', async () => {
    const r = rig([stalled(PROJECT)], both, { spent: read({ machine: false, projects: new Set() }) });
    const report = await r.planner.tick();
    expect(report.spendUnread).toBeUndefined();
    expect(r.warnings).toEqual([]);
  });
});

describe('capacity is the live roster: a ferret holds ONE slot however many tasks it is assigned', () => {
  const caps = (cap: number) => ({ capacity: { defaultProject: { maxRunning: cap }, machine: { maxRunning: cap } } });

  test('one live ferret on two DONE tasks leaves a slot under cap 2: the ready task is assigned, not stalled', async () => {
    const r = rig(
      [
        named('D1', { stage: 'done' }, { assignee: 'a' }),
        named('D2', { stage: 'done' }, { assignee: 'a' }),
        named('F3'),
      ],
      caps(2),
    );
    r.set.live.add('a');
    const report = await r.planner.tick();
    expect(report.plan?.assign).toEqual([{ card: 'F3', to: 'helper' }]);
    expect(report.stalled).toEqual([]);
  });

  test('one live ferret on a done task and a running one is one slot', async () => {
    const r = rig(
      [named('D1', { stage: 'done' }, { assignee: 'a' }), named('W', {}, { assignee: 'a' }), named('F3')],
      caps(2),
    );
    r.set.live.add('a');
    expect((await r.planner.tick()).plan?.assign).toEqual([{ card: 'F3', to: 'helper' }]);
  });

  test('two different live ferrets on two done tasks are two slots: the ready task stalls under cap 2', async () => {
    const r = rig(
      [
        named('D1', { stage: 'done' }, { assignee: 'a' }),
        named('D2', { stage: 'done' }, { assignee: 'b' }),
        named('F3'),
      ],
      caps(2),
    );
    r.set.live.add('a');
    r.set.live.add('b');
    const report = await r.planner.tick();
    expect(report.plan?.assign).toEqual([]);
    expect(report.stalled).toEqual(['F3']);
  });

  test('a live lead on one finished task holds the one slot of cap 1 until it stops', async () => {
    const r = rig([named('D1', { stage: 'done' }, { assignee: 'lead' }), named('F3')], caps(1));
    r.set.live.add('lead');
    expect((await r.planner.tick()).stalled).toEqual(['F3']);
    r.set.live.delete('lead');
    expect((await r.planner.tick()).resumed).toEqual(['F3']);
  });

  test('two live ferrets on two parents of one topic are two leads: the unrelated task stalls under cap 2', async () => {
    const topic = { ferret: 'lead', id: 'A7' } as never;
    const r = rig(
      [
        named('F1', { stage: 'spec', topic }, { assignee: 'a' }),
        named('F2', { stage: 'spec', topic }, { assignee: 'b' }),
        named('F3', {}, { parent: { id: 'F1' } as never }),
        named('F4', {}, { parent: { id: 'F2' } as never }),
        named('F5'),
      ],
      caps(2),
    );
    r.set.live.add('a');
    r.set.live.add('b');
    const report = await r.planner.tick();
    expect(report.plan?.assign.map(each => each.card)).toEqual(['F3', 'F4']);
    expect(report.stalled).toEqual(['F5']);
  });

  test('a board whose roster cannot be read plans and writes nothing but a deadline fail, and says why', async () => {
    const r = rig([named('F1', { deadline: NOW }), named('F2')], caps(1), {
      board: async () => {
        throw new Error('the board is unavailable');
      },
    });
    const report = await r.planner.tick();
    expect(report.plan).toBeNull();
    expect(report.problem).toContain('roster unknown');
    expect(report.problem).toContain('unavailable');
    // F1's own row says its deadline passed: it fails whatever else cannot be read; F2 (nothing wrong with it) is left alone
    expect(r.writes).toEqual(['F1']);
    expect(report.failed).toEqual(['F1']);
    expect(report.stalled).toEqual([]);
    expect(report.resumed).toEqual([]);
    expect(r.warnings.join(' ')).toContain('could not read the roster');
    expect((await r.planner.preview()).plan).toBeNull();
  });

  test('the roster is read ONCE per tick, and the board is mapped from that very snapshot', async () => {
    const seen: ReadonlySet<string>[] = [];
    let reads = 0;
    const r = rig([named('F1'), named('F2')], caps(1), {
      live: async () => {
        reads += 1;
        return new Set(reads === 1 ? [] : ['a']);
      },
      board: async live => {
        seen.push(live);
        const tasks = [named('F1'), named('F2')];
        return { tasks, index: new BoardIndex(tasks, MACHINE), revision: 1 };
      },
    });
    await r.planner.preview();
    expect(reads).toBe(1);
    expect(seen).toHaveLength(1);
    expect([...(seen[0] ?? [])]).toEqual([]);
  });

  test('a roster that cannot be read makes capacity unknown: nothing is assigned or resumed, and the reason is said', async () => {
    const r = rig([named('F1'), named('F2', { stage: 'stalled', resumeTo: 'work' })], caps(1), {
      live: async () => {
        throw new Error('ferrets is down');
      },
    });
    for (const report of [await r.planner.tick(), await r.planner.preview()]) {
      expect(report.plan).toBeNull();
      expect(report.problem).toContain('roster unknown');
      expect(report.problem).toContain('ferrets is down');
      expect(report.resumed).toEqual([]);
      expect(report.stalled).toEqual([]);
    }
    expect(r.writes).toEqual([]);
  });

  test('a board that throws something that is not an error is still said', async () => {
    const r = rig(
      [named('F1')],
      {},
      {
        board: async () => {
          throw 'down';
        },
      },
    );
    expect((await r.planner.tick()).problem).toContain('down');
  });
});

describe('a task a live ferret works reads as running whatever else is true, and is never kept stalled', () => {
  const limited = {
    capacity: { defaultProject: { maxRunning: 1 }, machine: { maxRunning: 1, usdPerDay: 5 } },
  };
  const off = (): Promise<never> => Promise.reject(new Error('Usage is off'));

  test('a stalled task a live ferret was started on leaves stalled through a spend outage, and the waiting one stays', async () => {
    const r = rig([named('F1', { stage: 'stalled', resumeTo: 'work' }, { assignee: 'a' }), named('F2')], limited, {
      spent: off,
    });
    r.set.live.add('a');
    const report = await r.planner.tick();
    expect(report.spendUnread).toBe(true);
    expect(report.resumed).toEqual(['F1']);
    expect(report.kept).toEqual([]);
    expect(stageOf(r, 'F1')).toBe('work');
    expect(report.stalled).toEqual(['F2']);
  });

  test('a stalled task nobody works is still kept by the outage', async () => {
    const r = rig([named('F1', { stage: 'stalled', resumeTo: 'work' })], limited, { spent: off });
    const report = await r.planner.tick();
    expect(report.kept).toEqual(['F1']);
    expect(report.resumed).toEqual([]);
    expect(stageOf(r, 'F1')).toBe('stalled');
  });
});

/** A lane source where Q's file is damaged while `state.bad` is set (a lane file edited by hand), P's never. */
const damaged = (state: { bad: boolean }): Partial<PlannerPorts> => ({
  laneSets: async projects => {
    if (state.bad && projects.includes(OTHER_PROJECT)) throw new LaneSetUnavailableError('boards/q.json: not json');
    return new Map(
      [
        [PROJECT, lanes(PROJECT)],
        [OTHER_PROJECT, lanes(OTHER_PROJECT)],
      ].filter(([project]) => projects.includes(project as string)) as never,
    );
  },
});

describe("a fail reads only the task's own row: a deadline overrides every wait", () => {
  const dep = [{ task: { id: 'F1' }, until: 'done-after' }] as never;
  const overdue = (over: Partial<Task> = {}, work: Partial<WorkBlock> = {}) =>
    named('F2', { deadline: NOW, ...work }, { dependsOn: dep, ...over });
  const block = { kind: 'someone-else', on: null, freedBy: 'outside-reply', since: NOW, note: 'vendor' } as never;
  const noteOf = (r: Rig, id: string) => ((r.tasks.get(id) as Task).history.at(-1) as { text: string }).text;

  test('a task waiting on an open dependency fails past its deadline, and the note says what it waited on, as of the plan', async () => {
    const r = rig([named('F1'), overdue()]);
    const report = await r.planner.tick();
    expect(report.failed).toEqual(['F2']);
    expect(stageOf(r, 'F2')).toBe('failed');
    expect(noteOf(r, 'F2')).toBe(
      `failed: deadline passed (it was due ${NOW}); as of ${LATER} it was waiting on done-after F1`,
    );
  });

  test('a stalled task past its deadline fails and says it waited for a slot; a world block is named by its kind', async () => {
    const r = rig([overdue({ dependsOn: [], worldBlocks: [block] }, { stage: 'stalled', resumeTo: 'work' })]);
    expect((await r.planner.tick()).failed).toEqual(['F2']);
    expect(noteOf(r, 'F2')).toBe(
      `failed: deadline passed (it was due ${NOW}); as of ${LATER} it was waiting on a slot, someone-else`,
    );
  });

  test('its write carries no board counter: the own row version every card write holds is all it stands on', async () => {
    const r = rig([named('F1'), overdue()]);
    await r.planner.tick();
    expect(r.guards).toEqual([{}]);
  });

  test('a block committed after the plan does not stop it', async () => {
    const r = rig([named('F1', { deadline: NOW })]);
    r.set.beforeWrite = () =>
      r.commit(() => r.tasks.set('F1', { ...(r.tasks.get('F1') as Task), worldBlocks: [block] }));
    expect((await r.planner.tick()).failed).toEqual(['F1']);
  });

  test('a dependency that REOPENED after the plan does not stop it (GPT #1 probe)', async () => {
    const r = rig([named('F1', { stage: 'done' }), overdue()]);
    r.set.beforeWrite = () => r.commit(() => r.tasks.set('F1', named('F1')));
    const report = await r.planner.tick();
    expect(report.failed).toEqual(['F2']);
    expect(report.refused).toEqual([]);
  });

  test('a ferret that STOPPED between the read and the commit changes nothing: the task fails either way (Opus probe B)', async () => {
    const r = rig([named('F1'), overdue({ assignee: 'a' })]);
    r.set.live.add('a');
    r.set.beforeWrite = () => r.set.live.delete('a');
    const report = await r.planner.tick();
    expect(report.failed).toEqual(['F2']);
    // a fresh plan, from the ferrets as they are now, says the same
    expect((await rig([named('F1'), overdue({ assignee: 'a' })]).planner.preview()).plan?.failed).toEqual([
      { card: 'F2', why: 'deadline passed' },
    ]);
  });

  test('a lane file damaged between the read and the commit changes nothing for a task in P (GPT #3 probe)', async () => {
    const state = { bad: false };
    const r = rig([named('F1', { deadline: NOW })], {}, damaged(state));
    r.set.beforeWrite = () => {
      state.bad = true;
    };
    const report = await r.planner.tick();
    expect(report.failed).toEqual(['F1']);
    expect(report.refused).toEqual([]);
  });

  test('a project closed for money still releases nothing, yet its dependent past its deadline fails (GPT #4 probe)', async () => {
    const target = named('F9', { stage: 'done' }, { projectId: OTHER_PROJECT });
    const waiting = named(
      'F1',
      { deadline: NOW },
      { dependsOn: [{ task: { id: 'F9' }, until: 'done-after' }] as never },
    );
    const r = rig(
      [target, waiting],
      { capacity: { projects: { [OTHER_PROJECT]: { usdPerDay: 5 } } } },
      {
        laneSets: async () =>
          new Map([
            [PROJECT, lanes(PROJECT)],
            [OTHER_PROJECT, lanes(OTHER_PROJECT)],
          ]),
        spent: async () => ({
          machineMicros: undefined,
          byProjectMicros: new Map([[OTHER_PROJECT, 1_000_000_000_000_001]]),
        }),
      },
    );
    const report = await r.planner.tick();
    expect(report.closed.map(each => each.project)).toEqual([OTHER_PROJECT]);
    expect(report.failed).toEqual(['F1']);
  });

  test('a write the store refused because the task row itself moved is said once and the pass is planned again', async () => {
    const r = rig(
      [named('F1', { deadline: NOW })],
      {},
      {
        write: async () => {
          throw new BoardError('version-conflict', 'the task changed while you were writing it');
        },
      },
    );
    const report = await r.planner.tick();
    expect(report.failed).toEqual([]);
    expect(report.refused).toEqual([{ task: 'F1', ...MOVED }]);
    expect(r.warnings).toEqual([]);
  });
});

describe('a stall or a resume commits only while the board is at the counter its plan was read at', () => {
  const capOne = { capacity: { defaultProject: { maxRunning: 1 }, machine: { maxRunning: 1 } } };

  test('each write carries the counter it was planned at, and the next stands on the counter the one before left', async () => {
    const r = rig([named('F1'), named('F2'), named('F3'), named('F4', { deadline: NOW })], capOne);
    const report = await r.planner.tick();
    expect(report.stalled).toEqual(['F2', 'F3']);
    expect(report.failed).toEqual(['F4']);
    // the fail goes first and moves the counter: the board is read again before the stalls, which stand on that counter
    expect(r.guards).toEqual([
      {},
      { revision: 2, committed: expect.any(Function) },
      { revision: 3, committed: expect.any(Function) },
    ]);
    expect(r.set.revision).toBe(4);
  });

  test('a commit between the plan and the write writes nothing and plans again: F2 resumed over the cap is stalled on that pass (GPT #5 probe)', async () => {
    // a is live but holds no Work; F1 is parked, F2 stalled: the plan resumes F2
    const r = rig([named('F1', { stage: 'parked' }), named('F2', { stage: 'stalled', resumeTo: 'work' })], capOne);
    r.set.live.add('a');
    // F1 is assigned to a and committed before F2's write
    r.set.beforeWrite = () => r.commit(() => r.tasks.set('F1', { ...(r.tasks.get('F1') as Task), assignee: 'a' }));
    const report = await r.planner.tick();
    expect(report.resumed).toEqual([]);
    expect(report.refused).toEqual([]);
    expect(stageOf(r, 'F2')).toBe('stalled');
    expect(report.plan?.stalled.map(each => each.card)).toEqual(['F2']);
  });

  test('a roster change that no commit shows is corrected by the NEXT tick: F1 resumed over the cap is stalled again', async () => {
    // F1 is stalled; F2 is assigned to b, who is not live yet. The plan sees one free slot and resumes F1.
    const r = rig(
      [
        named('F1', { stage: 'stalled', resumeTo: 'work' }, { createdAt: '2026-10-01T00:00:00.000Z' as never }),
        named('F2', {}, { assignee: 'b' }),
      ],
      capOne,
    );
    // b starts after the roster was read: no board commit, so the counter still matches and the resume lands
    r.set.beforeWrite = () => r.set.live.add('b');
    const first = await r.planner.tick();
    expect(first.resumed).toEqual(['F1']);
    expect(stageOf(r, 'F1')).toBe('work');
    // the next tick reads the roster as it is: b holds the one slot, so F1 waits again
    const second = await r.planner.tick();
    expect(second.stalled).toEqual(['F1']);
    expect(stageOf(r, 'F1')).toBe('stalled');
    expect((await r.planner.tick()).stalled).toEqual([]);
  });

  test('a board that keeps moving is planned again a few times, then left to the next tick: nothing is written, every task named', async () => {
    const r = rig([named('F1'), named('F2'), named('F3')], capOne);
    const arm = (): void => {
      r.set.beforeWrite = () => {
        r.commit(() => undefined);
        arm();
      };
    };
    arm();
    const report = await r.planner.tick();
    expect(report.stalled).toEqual([]);
    expect(report.refused).toEqual([
      { task: 'F2', ...MOVED },
      { task: 'F3', ...MOVED },
    ]);
    // one attempt per pass: the rest of a pass is not tried once the board has moved
    expect(r.writes).toEqual(['F2', 'F2', 'F2']);
    expect(stageOf(r, 'F2')).toBe('work');
  });

  test('a plan that cannot be made again ends the tick with what was written, and says what was left', async () => {
    let reads = 0;
    const r = rig([named('F1'), named('F2')], capOne, {
      board: async () => {
        reads += 1;
        if (reads > 1) throw new Error('the board is unavailable');
        const tasks = [named('F1'), named('F2')];
        return { tasks, index: new BoardIndex(tasks, MACHINE), revision: 1 };
      },
    });
    r.set.beforeWrite = () => r.commit(() => undefined);
    const report = await r.planner.tick();
    expect(report.plan?.stalled.map(each => each.card)).toEqual(['F2']);
    expect(report.refused).toEqual([{ task: 'F2', ...MOVED }]);
    expect(r.warnings.join(' ')).toContain('the board is unavailable');
  });
});

describe('one project the planner cannot trust never stops the others', () => {
  const inQ = (name: string, work: Partial<WorkBlock> = {}, over: Partial<Task> = {}) =>
    named(name, work, { projectId: OTHER_PROJECT, ...over });

  test('a damaged lane file in Q beside a good P: Q starts, stalls and resumes nothing but its overdue task still fails, and it is said once', async () => {
    const r = rig(
      [
        named('F1', { deadline: NOW }),
        inQ('F9', { deadline: NOW }),
        inQ('F7'),
        inQ('F8', { stage: 'stalled', resumeTo: 'work' }),
      ],
      { capacity: { defaultProject: { maxRunning: 1 } } },
      damaged({ bad: true }),
    );
    const report = await r.planner.tick();
    expect(report.failed).toEqual(['F1', 'F9']);
    expect(stageOf(r, 'F1')).toBe('failed');
    // nothing starts, stalls or resumes in Q: its deadline is the task's own fact, so F9 fails there too
    expect([stageOf(r, 'F9'), stageOf(r, 'F7'), stageOf(r, 'F8')]).toEqual(['failed', 'work', 'stalled']);
    expect(report.plan?.assign).toEqual([]);
    expect(report.plan?.stalled).toEqual([]);
    expect(report.stalled).toEqual([]);
    expect(report.resumed).toEqual([]);
    expect(report.closed).toEqual([
      { project: OTHER_PROJECT, why: 'its lanes could not be read (the board lanes are damaged and cannot be served)' },
    ]);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toContain(OTHER_PROJECT);
    expect((await r.planner.preview()).plan?.failed).toEqual([]);
  });

  test('a plain Work task in the good project is still assigned beside a damaged one', async () => {
    const r = rig([named('F1'), inQ('F9')], {}, damaged({ bad: true }));
    const report = await r.planner.preview();
    expect(report.plan?.assign).toEqual([{ card: 'F1', to: 'helper' }]);
  });

  test('a task in P that depends on a task in the damaged project waits, whatever that task is', async () => {
    const r = rig(
      [
        inQ('F3', { stage: 'done' }),
        named('F4', {}, { dependsOn: [{ task: { id: 'F3' }, until: 'done-after' }] as never }),
      ],
      {},
      damaged({ bad: true }),
    );
    expect((await r.planner.preview()).plan?.assign).toEqual([]);
    const good = rig(
      [
        inQ('F3', { stage: 'done' }),
        named('F4', {}, { dependsOn: [{ task: { id: 'F3' }, until: 'done-after' }] as never }),
      ],
      {},
      damaged({ bad: false }),
    );
    expect((await good.planner.preview()).plan?.assign).toEqual([{ card: 'F4', to: 'helper' }]);
  });

  describe('a legacy dependency target in a damaged project', () => {
    const dep = [{ task: { id: 'F1' }, until: 'done-after' }] as never;
    const legacy = () =>
      ({ ...named('F1'), work: undefined, projectId: OTHER_PROJECT, laneId: 'closed' }) as unknown as Task;

    test('its block stays open, so a dependent is not assigned; a dependent past its deadline fails all the same', async () => {
      const waiting = rig([legacy(), named('F2', {}, { dependsOn: dep })], {}, damaged({ bad: true }));
      const preview = await waiting.planner.preview();
      expect(preview.plan?.assign).toEqual([]);
      expect(preview.closed.map(each => each.project)).toEqual([]);
      const late = rig([legacy(), named('F2', { deadline: NOW }, { dependsOn: dep })], {}, damaged({ bad: true }));
      const report = await late.planner.tick();
      expect(report.failed).toEqual(['F2']);
      expect(late.warnings).toHaveLength(1);
    });
  });

  test('a spend figure the scheduler cannot hold closes that project only: the others still plan and fail, and so does the closed one by its deadline', async () => {
    const r = rig(
      [named('F1', { deadline: NOW }), inQ('F9', { deadline: NOW }), inQ('F7')],
      { capacity: { projects: { [OTHER_PROJECT]: { usdPerDay: 5 } } } },
      { spent: async () => ({ machineMicros: undefined, byProjectMicros: new Map([[OTHER_PROJECT, 1.5]]) }) },
    );
    const report = await r.planner.tick();
    expect(report.failed).toEqual(['F1', 'F9']);
    expect(stageOf(r, 'F7')).toBe('work');
    expect(report.plan?.assign).toEqual([]);
    expect(report.closed).toEqual([
      { project: OTHER_PROJECT, why: 'what was spent today in it is not a figure the scheduler can hold' },
    ]);
    expect(r.warnings.join(' ')).toContain(`the planner left project ${OTHER_PROJECT} alone`);
  });

  describe('a project left alone still holds its slots (Opus probe A, GPT #2 probe)', () => {
    const capOne = { capacity: { machine: { maxRunning: 1 } } };
    const held = () => inQ('F9', {}, { assignee: 'a' });

    test('an emergency in the good project takes NO slot the closed project holds: it stalls on capacity, with nobody paused', async () => {
      const r = rig([named('F1', { emergency: true }), held()], capOne, damaged({ bad: true }));
      r.set.live.add('a');
      const report = await r.planner.tick();
      expect(report.plan?.assign).toEqual([]);
      expect(report.plan?.preempt).toEqual([]);
      expect(report.plan?.stalled).toEqual([
        { card: 'F1', code: 'capacity', why: 'machine is at capacity (1 of 1 running)' },
      ]);
      expect(report.stalled).toEqual(['F1']);
      expect(stageOf(r, 'F1')).toBe('stalled');
      expect(stageOf(r, 'F9')).toBe('work');
    });

    test('an emergency that is already stalled is not resumed into a slot that is not free', async () => {
      const r = rig(
        [named('F1', { emergency: true, stage: 'stalled', resumeTo: 'work' }), held()],
        capOne,
        damaged({ bad: true }),
      );
      r.set.live.add('a');
      const report = await r.planner.tick();
      expect(report.resumed).toEqual([]);
      expect(report.plan?.stalled.map(each => each.card)).toEqual(['F1']);
      expect(stageOf(r, 'F1')).toBe('stalled');
    });

    test('the same board with Q healthy pauses its card for the emergency: the closed project is what is left out', async () => {
      const r = rig([named('F1', { emergency: true }), held()], capOne, damaged({ bad: false }));
      r.set.live.add('a');
      expect((await r.planner.preview()).plan?.preempt).toEqual([{ pause: 'F9', for: 'F1' }]);
    });

    test('a running task of an OPEN project is still the victim when a closed project holds the other slot', async () => {
      const r = rig(
        [named('F1', { emergency: true }), held(), named('F2', {}, { assignee: 'b' })],
        { capacity: { machine: { maxRunning: 2 } } },
        damaged({ bad: true }),
      );
      r.set.live.add('a').add('b');
      const report = await r.planner.preview();
      expect(report.plan?.preempt).toEqual([{ pause: 'F2', for: 'F1' }]);
      expect(report.plan?.assign).toEqual([{ card: 'F1', to: 'helper' }]);
    });
  });
});

describe('a deadline fail stands on its own row only: nothing else unreadable stops one (r9 A)', () => {
  const capOne = { capacity: { defaultProject: { maxRunning: 1 }, machine: { maxRunning: 1 } } };
  const down = (what: string) => async (): Promise<never> => {
    throw new Error(`${what} down`);
  };

  test('P1: only asks() throws: the tick does not reject, F1 fails, and nothing else is planned', async () => {
    const r = rig([named('F1', { deadline: NOW }), named('F2')], {}, { asks: down('asks') });
    const report = await r.planner.tick();
    expect(stageOf(r, 'F1')).toBe('failed');
    expect(report.failed).toEqual(['F1']);
    expect(report.plan).toBeNull();
    expect(report.problem).toContain('asks down');
    expect(r.writes).toEqual(['F1']);
    expect(r.warnings.join(' ')).toContain('asks down');
  });

  test('P2: only ferrets.list (the roster) throws: F1 fails, the plan says the roster is unknown', async () => {
    const r = rig([named('F1', { deadline: NOW })], {}, { live: down('ferrets') });
    const report = await r.planner.tick();
    expect(stageOf(r, 'F1')).toBe('failed');
    expect(report).toMatchObject({ plan: null, failed: ['F1'], stalled: [], resumed: [] });
    expect(report.problem).toContain('roster unknown');
  });

  test('only the round-roles read throws: F1 fails, no stall or resume is written', async () => {
    const r = rig([named('F1', { deadline: NOW }), named('F2'), named('F3')], capOne, { roles: down('roles') });
    const report = await r.planner.tick();
    expect(report).toMatchObject({ plan: null, failed: ['F1'], stalled: [] });
    expect(stageOf(r, 'F2')).toBe('work');
  });

  test('the holding scan fails (the combined board read throws): the overdue F1 and the stalled-over-deadline F3 still fail', async () => {
    const r = rig(
      [named('F1', { deadline: NOW }), named('F2'), named('F3', { deadline: NOW, stage: 'stalled', resumeTo: 'work' })],
      {},
      { board: down('holdings') },
    );
    const report = await r.planner.tick();
    expect(report.failed).toEqual(['F1', 'F3']);
    expect(stageOf(r, 'F2')).toBe('work');
    expect(report.plan).toBeNull();
    // the picture could not be read, so the reason is read from the task's own row: a stall says it waited for a slot
    expect(((r.tasks.get('F3') as Task).history.at(-1) as { text: string }).text).toBe(
      `failed: deadline passed (it was due ${NOW}); as of ${LATER} it was waiting on a slot`,
    );
  });

  test('P4: a schedule refusal anywhere on the board (a duplicate id on an unrelated card) stops no fail', async () => {
    const f1 = named('F1', { deadline: NOW });
    const dup = named('F2');
    const r = rig(
      [f1, dup],
      {},
      {
        board: async () => ({ tasks: [f1, dup, dup], index: new BoardIndex([f1, dup], MACHINE), revision: 1 }),
      },
    );
    const preview = await r.planner.preview();
    const report = await r.planner.tick();
    expect(preview.plan).toBeNull();
    expect(report).toMatchObject({ plan: null, failed: ['F1'], problem: 'duplicate task id F2' });
    expect(stageOf(r, 'F1')).toBe('failed');
    expect(stageOf(r, 'F2')).toBe('work');
  });

  test('a read of the compute that THROWS (not a refusal) is a problem, never a rejected tick, and the fail stands', async () => {
    const r = rig(
      [named('F1', { deadline: NOW })],
      {},
      {
        work: () => {
          throw new Error('config unreadable');
        },
      },
    );
    const report = await r.planner.tick();
    expect(report.failed).toEqual(['F1']);
    expect(report.problem).toContain('config unreadable');
    expect((await r.planner.preview()).problem).toContain('config unreadable');
  });

  test('the deadline rows cannot be read: it is said, nothing fails, and the rest of the plan still goes on', async () => {
    const r = rig([named('F1'), named('F2'), named('F3')], capOne, { candidates: down('rows') });
    const report = await r.planner.tick();
    expect(report.failed).toEqual([]);
    expect(report.stalled).toEqual(['F2', 'F3']);
    expect(report.problem).toBe('the deadlines could not be read: rows down');
    expect(r.warnings.join(' ')).toContain('could not read the deadlines: rows down');
  });

  test('the deadline rows AND the roster cannot be read: both are said', async () => {
    const r = rig([named('F1', { deadline: NOW })], {}, { candidates: down('rows'), live: down('ferrets') });
    const report = await r.planner.tick();
    expect(report.plan).toBeNull();
    expect(report.problem).toContain('the deadlines could not be read: rows down; roster unknown');
    expect(stageOf(r, 'F1')).toBe('work');
  });

  test('a replan whose compute throws after a fail and a refused stall keeps the report of what was written', async () => {
    let reads = 0;
    const r = rig([named('F1'), named('F2'), named('F3', { deadline: NOW })], capOne, {
      board: async () => {
        reads += 1;
        if (reads >= 3) throw new Error('the board is unavailable');
        const tasks = [...r.tasks.values()];
        return { tasks, index: new BoardIndex(tasks, MACHINE), revision: r.set.revision };
      },
      // the fail is written first; the next write (the stall) finds the board moved
      changed: () => {
        r.set.beforeWrite = () => r.commit(() => undefined);
      },
    });
    const report = await r.planner.tick();
    expect(report.failed).toEqual(['F3']);
    expect(report.refused).toEqual([{ task: 'F2', ...MOVED }]);
    expect(report.problem).toContain('the board is unavailable');
    expect(stageOf(r, 'F3')).toBe('failed');
  });

  test('a fail that moved the board is followed by ONE quiet second look: the stalls stand on the counter it left', async () => {
    const r = rig([named('F1'), named('F2'), named('F3', { deadline: NOW })], capOne);
    const report = await r.planner.tick();
    expect(report).toMatchObject({ failed: ['F3'], stalled: ['F2'], refused: [] });
    expect(r.guards[1]).toMatchObject({ revision: 2 });
  });
});

describe('a stalled task fails past its deadline, whatever it returns to (r9 A, GPT #4)', () => {
  test.each(['spec', 'plans', 'work'] as const)(
    'stalled on its way back to %s fails, and its resumeTo goes',
    async resumeTo => {
      const r = rig([named('F1', { stage: 'stalled', resumeTo, deadline: NOW })]);
      const report = await r.planner.tick();
      expect(report.failed).toEqual(['F1']);
      expect(report.plan?.failed).toEqual([]);
      const task = r.tasks.get('F1') as Task;
      expect(task.work?.stage).toBe('failed');
      expect(task.work?.resumeTo).toBeUndefined();
      expect((task.history.at(-1) as { text: string }).text).toContain('a slot');
    },
  );

  test('a stalled task of another phase within its deadline is untouched: its resume belongs to the workflow that recorded it', async () => {
    const r = rig([
      named('F1', { stage: 'stalled', resumeTo: 'spec' }),
      named('F2', { stage: 'stalled', resumeTo: 'plans', deadline: '2026-12-01T00:00:00.000Z' }),
    ]);
    const report = await r.planner.tick();
    expect(r.writes).toEqual([]);
    expect(report).toMatchObject({ failed: [], resumed: [], stalled: [] });
  });

  test('P3: the preview shows the stalled-to-spec fail the tick will write', async () => {
    const r = rig([named('F1', { stage: 'stalled', resumeTo: 'spec', deadline: NOW })]);
    expect((await r.planner.preview()).plan?.failed).toEqual([{ card: 'F1', why: 'deadline passed' }]);
  });
});

describe('the fail note is bounded to the contract note limit and can never veto the write (r9 A, GPT #2)', () => {
  const MAX = 2048;
  const noteOfF1 = (r: Rig) => ((r.tasks.get('F1') as Task).history.at(-1) as { text: string }).text;
  const kinds = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      kind: `${'a'.repeat(46)}${String(i + 10)}`,
      on: null,
      freedBy: 'by-hand',
      since: NOW,
      note: 'x',
    }));

  test.each([43, 64])('P5: %d open world blocks of 48 characters: F1 fails with a note that fits', async count => {
    const r = rig([named('F1', { deadline: NOW }, { worldBlocks: kinds(count) } as unknown as Partial<Task>)]);
    const report = await r.planner.tick();
    expect(report.failed).toEqual(['F1']);
    expect(report.refused).toEqual([]);
    expect(stageOf(r, 'F1')).toBe('failed');
    const text = noteOfF1(r);
    expect(text.length).toBeLessThanOrEqual(MAX);
    expect(text.startsWith(`failed: deadline passed (it was due ${NOW}); as of ${LATER} it was waiting on `)).toBe(
      true,
    );
    expect(text).toMatch(/, and \d+ more$/);
  });

  test('the largest dependency list (128 open dependencies) fails with a note that fits, and says how many more', async () => {
    const targets = Array.from({ length: 128 }, (_, i) => `F${i + 2}`);
    const dependsOn = targets.map(id => ({ task: { id }, until: 'done-after' })) as never;
    const r = rig([...targets.map(id => named(id)), named('F1', { deadline: NOW }, { dependsOn })]);
    const report = await r.planner.tick();
    expect(report.failed).toEqual(['F1']);
    expect(report.refused).toEqual([]);
    const text = noteOfF1(r);
    expect(text.length).toBeLessThanOrEqual(MAX);
    expect(text).toContain('done-after F2, done-after F3,');
    expect(text).toMatch(/, and \d+ more$/);
  });

  test('a short wait list is named whole, with no "more"', async () => {
    const r = rig([named('F1', { deadline: NOW }, { worldBlocks: kinds(3) } as unknown as Partial<Task>)]);
    await r.planner.tick();
    expect(noteOfF1(r)).not.toContain(' more');
    expect(noteOfF1(r)).toContain(`${'a'.repeat(46)}12`);
  });
});
