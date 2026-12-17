import { describe, expect, test } from 'bun:test';
import { type Task, type TaskId, type WorkBlock, type WorkConfig, WorkConfigSchema } from '../../../contract/index.ts';
import type { SpentToday } from '../../../daemon/lib/work/to-scheduler.ts';
import { BoardError, BoardIndex } from '../../../daemon/lib/board/index.ts';
import { LaneSetUnavailableError } from '../../../daemon/lib/lanes/errors.ts';
import { dependencyTargets, type PlannerPorts, WorkPlanner } from '../../../daemon/lib/work/planner.ts';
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
  readonly set: {
    work: WorkConfig;
    live: Set<string>;
    roles: Map<string, number>;
    spend: () => Promise<never> | undefined;
    /** The version each row has now (1 until a test moves it): what the plan's snapshot and a write's guard are tested against. */
    versions: Map<string, number>;
    /** The version of every lane set now. */
    laneVersion: number;
    /** Runs at the start of each write, before the task is read: the commit that races the plan. */
    beforeWrite: (() => void) | undefined;
    /** The projects whose lane sets were held still around a commit. */
    held: (readonly string[])[];
  };
}

const rig = (tasks: readonly Task[], work: unknown = {}, over: Partial<PlannerPorts> = {}): Rig => {
  const map = new Map(tasks.map(task => [task.id as string, task]));
  const warnings: string[] = [];
  const changed: string[] = [];
  const writes: string[] = [];
  const set = {
    work: WorkConfigSchema.parse(work),
    live: new Set<string>(),
    roles: new Map<string, number>(),
    spend: (): Promise<never> | undefined => undefined,
    versions: new Map<string, number>(),
    laneVersion: 1,
    beforeWrite: undefined as (() => void) | undefined,
    held: [] as (readonly string[])[],
  };
  const versionsNow = (): Map<TaskId, number> =>
    new Map([...map.keys()].map(key => [key as TaskId, set.versions.get(key) ?? 1]));
  const ports: PlannerPorts = {
    board: async () => ({
      tasks: [...map.values()],
      index: new BoardIndex([...map.values()], MACHINE),
      versions: versionsNow(),
    }),
    laneSets: async () => new Map([[PROJECT, { ...lanes(PROJECT), version: set.laneVersion }]]),
    holdLanes: async (projects, work) => {
      set.held.push(projects);
      return await work();
    },
    // a COPY: the planner's snapshot must not move when the test changes the roster afterwards
    live: async () => new Set(set.live),
    roles: async () => set.roles,
    asks: async () => new Map(),
    spent: async () => ({ machineMicros: 1_000_000, byProjectMicros: new Map([[PROJECT, 1_000_000]]) }),
    work: () => set.work,
    write: async (id, decide, guard) => {
      writes.push(id);
      set.beforeWrite?.();
      const out = await decide(map.get(id));
      if (out.task === null) return out.result;
      const task = out.task;
      const commit = async () => {
        for (const row of guard.rows ?? [])
          if ((set.versions.get(row.id) ?? 1) !== row.version)
            throw new BoardError('version-conflict', 'a row the decision read moved');
        map.set(id, task);
        return out.result;
      };
      return guard.around === undefined ? await commit() : await guard.around(commit);
    },
    now: () => LATER,
    changed: list => changed.push(...list.map(task => task.id as string)),
    diagnostics: { warn: message => warnings.push(message) },
    ...over,
  };
  return { planner: new WorkPlanner(ports), tasks: map, warnings, changed, writes, set };
};

const stageOf = (r: Rig, id: string): string | undefined => r.tasks.get(id)?.work?.stage;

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

describe('a task that changed after the plan was made is never failed or stalled from the old picture', () => {
  /** A rig whose plan sees `seen` while the stored row (what the write reads) is `stored`. */
  const stale = (seen: Task, stored: Task, work: unknown = {}) => {
    const r = rig([stored], work, {
      board: async () => ({ tasks: [seen], index: new BoardIndex([seen], MACHINE), versions: new Map() }),
    });
    return r;
  };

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

  test('a stage that moved between the plan and the write is left alone, for a stall and for a way back', async () => {
    const crowded = { capacity: { defaultProject: { maxRunning: 1 } } };
    const stall = rig([named('F1'), named('F2')], crowded, {
      board: async () => {
        const both = [named('F1'), named('F2')];
        return { tasks: both, index: new BoardIndex(both, MACHINE), versions: new Map() };
      },
    });
    // F2 moved to built after the snapshot
    stall.tasks.set('F2', named('F2', { stage: 'built' }));
    expect((await stall.planner.tick()).stalled).toEqual([]);
    expect(stageOf(stall, 'F2')).toBe('built');
    const back = named('F3', { stage: 'stalled', resumeTo: 'work' });
    const r = stale(back, named('F3', { stage: 'stalled', resumeTo: 'spec' }));
    expect((await r.planner.tick()).resumed).toEqual([]);
  });

  test('a task dropped between the plan and the write is left alone', async () => {
    const seen = named('F1', { deadline: NOW });
    const r = stale(seen, { ...seen, dropped: { reason: 'no', at: NOW } as never });
    expect((await r.planner.tick()).failed).toEqual([]);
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
      { board: async () => ({ tasks: [dup, dup], index: new BoardIndex([dup], MACHINE), versions: new Map() }) },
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

  test('a ferret started between the plan and the write stops a stall from landing on its task', async () => {
    const seen = [named('F1', {}, { assignee: 'a' }), named('F2')];
    const r = rig([seen[0]!, { ...seen[1]!, assignee: 'b' }], capOne, {
      board: async () => ({ tasks: seen, index: new BoardIndex(seen, MACHINE), versions: new Map() }),
    });
    r.set.live.add('a');
    r.set.live.add('b');
    const report = await r.planner.tick();
    expect(report.plan?.stalled.map(each => each.card)).toEqual(['F2']);
    expect(report.stalled).toEqual([]);
    expect(stageOf(r, 'F2')).toBe('work');
  });

  test('nor does a fail land on a task whose ferret started after the plan', async () => {
    const seen = [named('F1', { deadline: NOW })];
    const r = rig(
      [{ ...seen[0]!, assignee: 'b' }],
      {},
      {
        board: async () => ({ tasks: seen, index: new BoardIndex(seen, MACHINE), versions: new Map() }),
      },
    );
    r.set.live.add('b');
    const report = await r.planner.tick();
    expect(report.plan?.failed.map(each => each.card)).toEqual(['F1']);
    expect(report.failed).toEqual([]);
    expect(stageOf(r, 'F1')).toBe('work');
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

  test('a board whose roster cannot be read plans nothing, writes nothing and says why', async () => {
    const r = rig([named('F1', { deadline: NOW }), named('F2')], caps(1), {
      board: async () => {
        throw new Error('the board is unavailable');
      },
    });
    const report = await r.planner.tick();
    expect(report.plan).toBeNull();
    expect(report.problem).toContain('roster unknown');
    expect(report.problem).toContain('unavailable');
    expect(r.writes).toEqual([]);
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
        return { tasks, index: new BoardIndex(tasks, MACHINE), versions: new Map() };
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

describe('a stall or a fail is decided again from the CURRENT row, inside its write', () => {
  /** A rig whose plan sees `seen` while the stored rows (what each write reads) are `stored`. */
  const stale = (seen: readonly Task[], stored: readonly Task[], work: unknown = {}) =>
    rig(stored, work, {
      board: async () => ({ tasks: seen, index: new BoardIndex(seen, MACHINE), versions: new Map() }),
    });
  const block = { kind: 'someone-else', on: null, freedBy: 'outside-reply', since: NOW, note: 'vendor' } as never;

  test('a block committed between the plan and the write stops the fail: the deadline alone is not enough', async () => {
    const r = stale([named('F1', { deadline: NOW })], [named('F1', { deadline: NOW }, { worldBlocks: [block] })]);
    const report = await r.planner.tick();
    expect(report.plan?.failed).toEqual([{ card: 'F1', why: 'deadline passed' }]);
    expect(report.failed).toEqual([]);
    expect(stageOf(r, 'F1')).toBe('work');
    expect(r.changed).toEqual([]);
  });

  test('a block committed between the plan and the write stops the stall', async () => {
    const seen = [named('F1'), named('F2')];
    const r = stale(seen, [named('F1'), named('F2', {}, { worldBlocks: [block] })], {
      capacity: { defaultProject: { maxRunning: 1 } },
    });
    const report = await r.planner.tick();
    expect(report.plan?.stalled.map(each => each.card)).toEqual(['F2']);
    expect(report.stalled).toEqual([]);
    expect(stageOf(r, 'F2')).toBe('work');
  });

  test('a block lifted between the plan and the write leaves the way back as it was: the decision is the same', async () => {
    const stalled = named('F2', { stage: 'stalled', resumeTo: 'work' }, { worldBlocks: [block] });
    const r = stale([stalled], [named('F2', { stage: 'stalled', resumeTo: 'work' })]);
    expect((await r.planner.tick()).resumed).toEqual(['F2']);
  });

  test('the decision a write makes is the one the tick made: an unchanged row is written', async () => {
    const r = stale([named('F1', { deadline: NOW })], [named('F1', { deadline: NOW })]);
    expect((await r.planner.tick()).failed).toEqual(['F1']);
  });

  test('a task already as the plan says is not even read: a second tick makes no write call', async () => {
    const r = rig([named('F1'), named('F2')], { capacity: { defaultProject: { maxRunning: 1 } } });
    await r.planner.tick();
    const calls = r.writes.length;
    await r.planner.tick();
    expect(r.writes.length).toBe(calls);
  });

  describe('the rows its blocks name are GUARDED in the commit, not read again', () => {
    const dep = [{ task: { id: 'F1' }, until: 'done-after' }] as never;
    const late = () => named('F2', { deadline: NOW }, { dependsOn: dep });
    const stage = (id: string, stage: 'done' | 'work' | 'dropped') => named(id, { stage });
    const legacyInQ = () =>
      ({ ...named('F1'), work: undefined, projectId: OTHER_PROJECT, laneId: 'closed' }) as unknown as Task;

    test('a dependency that REOPENED after the plan stops the fail: its version moved, so nothing is written', async () => {
      const r = rig([stage('F1', 'done'), late()]);
      r.set.beforeWrite = () => {
        r.tasks.set('F1', stage('F1', 'work'));
        r.set.versions.set('F1', 2);
      };
      const report = await r.planner.tick();
      expect(report.plan?.failed).toEqual([{ card: 'F2', why: 'deadline passed' }]);
      expect(report.failed).toEqual([]);
      expect(report.refused).toEqual([
        { task: 'F2', why: 'the board changed under it: it is planned again next tick' },
      ]);
      expect(stageOf(r, 'F2')).toBe('work');
      expect(r.changed).toEqual([]);
    });

    test('a dependency that is still done leaves the fail as planned', async () => {
      const r = rig([stage('F1', 'done'), late()]);
      expect((await r.planner.tick()).failed).toEqual(['F2']);
    });

    test('guards only the rows its own dependencies name, each at the version the plan read it at', async () => {
      const guards: unknown[] = [];
      const all = [stage('F1', 'done'), late(), named('F3', { deadline: NOW })];
      const counting = new WorkPlanner({
        board: async () => ({
          tasks: all,
          index: new BoardIndex(all, MACHINE),
          versions: new Map([['F1' as TaskId, 7]]),
        }),
        laneSets: async () => new Map([[PROJECT, lanes(PROJECT)]]),
        holdLanes: async (_projects, work) => await work(),
        live: async () => new Set(),
        roles: async () => new Map(),
        asks: async () => new Map(),
        spent: async () => ({ machineMicros: 0, byProjectMicros: new Map() }),
        work: () => WorkConfigSchema.parse({}),
        write: async (id, decide, guard) => {
          guards.push([id, guard.rows]);
          return (await decide(all.find(task => task.id === id))).result;
        },
        now: () => LATER,
        changed: () => undefined,
        diagnostics: { warn: () => undefined },
      });
      await counting.tick();
      expect(guards).toEqual([
        ['F2', [{ id: 'F1', version: 7 }]],
        ['F3', []],
      ]);
    });

    test("a dependency in ANOTHER project has that project's lane set loaded, a project with no Work included", async () => {
      const asked: (readonly string[])[] = [];
      const r = rig(
        [legacyInQ(), named('F2', {}, { dependsOn: dep })],
        {},
        {
          laneSets: async projects => (
            asked.push(projects),
            new Map([
              [PROJECT, lanes(PROJECT)],
              [OTHER_PROJECT, lanes(OTHER_PROJECT)],
            ])
          ),
        },
      );
      const report = await r.planner.preview();
      expect(asked).toEqual([[PROJECT], [OTHER_PROJECT]]);
      expect(report.plan?.assign).toEqual([{ card: 'F2', to: 'helper' }]);
    });

    test("the lane sets a decision used are held still while its commit checks them: the dependency's project", async () => {
      const r = rig(
        [legacyInQ(), late()],
        {},
        {
          laneSets: async projects =>
            new Map(
              [
                [PROJECT, lanes(PROJECT)],
                [OTHER_PROJECT, lanes(OTHER_PROJECT)],
              ].filter(([project]) => projects.includes(project as string)) as never,
            ),
        },
      );
      expect((await r.planner.tick()).failed).toEqual(['F2']);
      expect(r.set.held).toEqual([[OTHER_PROJECT]]);
    });

    test("an OBSOLETE lane set stops the fail: the dependency target's lanes were edited after the plan, so nothing is written", async () => {
      let version = 1;
      const r = rig(
        [legacyInQ(), late()],
        {},
        {
          laneSets: async projects =>
            new Map(
              [
                [PROJECT, lanes(PROJECT)],
                [OTHER_PROJECT, { ...lanes(OTHER_PROJECT), version }],
              ].filter(([project]) => projects.includes(project as string)) as never,
            ),
        },
      );
      // the owner edits Q's lanes after the plan read them and before the write commits
      r.set.beforeWrite = () => {
        version = 2;
      };
      const report = await r.planner.tick();
      expect(report.plan?.failed).toEqual([{ card: 'F2', why: 'deadline passed' }]);
      expect(report.failed).toEqual([]);
      expect(report.refused).toEqual([
        { task: 'F2', why: 'the board changed under it: it is planned again next tick' },
      ]);
      expect(stageOf(r, 'F2')).toBe('work');
    });

    test('a lane set that did not change leaves the fail as planned, and one with no lane set at all matches itself', async () => {
      const r = rig(
        [legacyInQ(), late()],
        {},
        {
          laneSets: async projects =>
            new Map(
              [
                [PROJECT, lanes(PROJECT)],
                [OTHER_PROJECT, lanes(OTHER_PROJECT)],
              ].filter(([project]) => projects.includes(project as string)) as never,
            ),
        },
      );
      expect((await r.planner.tick()).failed).toEqual(['F2']);
      const bare = rig([stage('F1', 'done'), late()], {}, { laneSets: async () => new Map() });
      expect((await bare.planner.tick()).failed).toEqual(['F2']);
    });

    test('a task whose blocks now name a row the plan did not carry is not written: the dependencies changed', async () => {
      const seen = [stage('F1', 'done'), late()];
      const changed = named(
        'F2',
        { deadline: NOW },
        {
          dependsOn: [...(dep as never[]), { task: { id: 'F3' }, until: 'done-after' }] as never,
        },
      );
      const r = rig(
        [stage('F1', 'done'), stage('F3', 'done'), changed],
        {},
        {
          board: async () => ({ tasks: seen, index: new BoardIndex(seen, MACHINE), versions: new Map() }),
        },
      );
      const report = await r.planner.tick();
      expect(report.plan?.failed).toEqual([{ card: 'F2', why: 'deadline passed' }]);
      expect(report.failed).toEqual([]);
      expect(stageOf(r, 'F2')).toBe('work');
    });

    test('a write the store refused because a row it read moved is said once and left: no warning, planned again next tick', async () => {
      const r = rig(
        [stage('F1', 'done'), late()],
        {},
        {
          write: async () => {
            throw new BoardError('version-conflict', 'the task changed while you were writing it');
          },
        },
      );
      const report = await r.planner.tick();
      expect(report.failed).toEqual([]);
      expect(report.refused).toEqual([
        { task: 'F2', why: 'the board changed under it: it is planned again next tick' },
      ]);
      expect(r.warnings).toEqual([]);
    });
  });

  test('a task whose current row cannot be mapped is not written', async () => {
    const seen = named('F1', { deadline: NOW });
    const r = stale([seen], [{ ...seen, createdAt: 'not-an-instant' as never }]);
    const report = await r.planner.tick();
    expect(report.plan?.failed).toEqual([{ card: 'F1', why: 'deadline passed' }]);
    expect(report.failed).toEqual([]);
    expect(stageOf(r, 'F1')).toBe('work');
  });
});

describe('the roster is evidence: a stopped ferret never causes a fail', () => {
  const dep = [{ task: { id: 'F1' }, until: 'done-after' }] as never;
  // F2 is overdue, assigned to live ferret a and waits on open F1: it fails ONLY while a is live (a running task fails whatever it waits on)
  const overdue = () => [named('F1'), named('F2', { deadline: NOW }, { assignee: 'a', dependsOn: dep })];

  test('a ferret that STOPPED after the plan and before the commit stops the fail: nothing is written, and it is planned again', async () => {
    const r = rig(overdue());
    r.set.live.add('a');
    r.set.beforeWrite = () => r.set.live.delete('a');
    const report = await r.planner.tick();
    expect(report.plan?.failed).toEqual([{ card: 'F2', why: 'deadline passed' }]);
    expect(report.failed).toEqual([]);
    expect(report.refused).toEqual([{ task: 'F2', why: 'the board changed under it: it is planned again next tick' }]);
    expect(stageOf(r, 'F2')).toBe('work');
    // the next tick sees the ferret gone: F2 only waits
    expect((await r.planner.tick()).plan?.failed).toEqual([]);
  });

  test('a ferret that STARTED after the plan changes the roster too: the stall or fail it rested on is planned again', async () => {
    const r = rig(overdue());
    r.set.live.add('a');
    r.set.beforeWrite = () => r.set.live.add('b');
    const report = await r.planner.tick();
    expect(report.failed).toEqual([]);
    expect(report.refused).toHaveLength(1);
    expect(stageOf(r, 'F2')).toBe('work');
  });

  test('a roster that did not change leaves the fail as planned', async () => {
    const r = rig(overdue());
    r.set.live.add('a');
    expect((await r.planner.tick()).failed).toEqual(['F2']);
    expect(stageOf(r, 'F2')).toBe('failed');
  });

  test('a roster that cannot be read at the commit writes nothing, and says so', async () => {
    let reads = 0;
    const r = rig(
      overdue(),
      {},
      {
        live: async () => {
          reads += 1;
          if (reads > 1) throw new Error('ferrets is down');
          return new Set(['a']);
        },
      },
    );
    const report = await r.planner.tick();
    expect(report.failed).toEqual([]);
    expect(report.refused).toEqual([{ task: 'F2', why: 'it could not be written' }]);
    expect(r.warnings.join(' ')).toContain('ferrets is down');
    expect(stageOf(r, 'F2')).toBe('work');
  });
});

describe('one project the planner cannot trust never stops the others', () => {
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
  const inQ = (name: string, work: Partial<WorkBlock> = {}, over: Partial<Task> = {}) =>
    named(name, work, { projectId: OTHER_PROJECT, ...over });

  test('a damaged lane file in Q beside a good P: P still fails its overdue task, Q is left alone and said once', async () => {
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
    expect(report.failed).toEqual(['F1']);
    expect(stageOf(r, 'F1')).toBe('failed');
    // nothing starts, stalls, resumes or fails in Q
    expect([stageOf(r, 'F9'), stageOf(r, 'F7'), stageOf(r, 'F8')]).toEqual(['work', 'work', 'stalled']);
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
    const overdue = () => named('F2', { deadline: NOW }, { assignee: 'a', dependsOn: dep });

    test('its block stays open, so a dependent that is only waiting is not failed', async () => {
      const r = rig([legacy(), named('F2', { deadline: NOW }, { dependsOn: dep })], {}, damaged({ bad: true }));
      const report = await r.planner.tick();
      expect(report.plan?.failed).toEqual([]);
      expect(report.failed).toEqual([]);
      expect(report.closed.map(each => each.project)).toEqual([]);
      expect(r.warnings).toHaveLength(1);
    });

    test('a running dependent still fails (it does not depend on lanes), and the commit accepts a lane set that stayed unreadable', async () => {
      const r = rig([legacy(), overdue()], {}, damaged({ bad: true }));
      r.set.live.add('a');
      expect((await r.planner.tick()).failed).toEqual(['F2']);
    });

    test('a lane set that BECAME readable, or unreadable, between the plan and the commit stops the write', async () => {
      for (const [before, after] of [
        [true, false],
        [false, true],
      ] as const) {
        const state = { bad: before };
        const r = rig([legacy(), overdue()], {}, damaged(state));
        r.set.live.add('a');
        r.set.beforeWrite = () => {
          state.bad = after;
        };
        const report = await r.planner.tick();
        expect(report.failed).toEqual([]);
        expect(report.refused).toEqual([
          { task: 'F2', why: 'the board changed under it: it is planned again next tick' },
        ]);
        expect(stageOf(r, 'F2')).toBe('work');
      }
    });
  });

  test('a spend figure the scheduler cannot hold closes that project only: the others still plan and fail', async () => {
    const r = rig(
      [named('F1', { deadline: NOW }), inQ('F9', { deadline: NOW }), inQ('F7')],
      { capacity: { projects: { [OTHER_PROJECT]: { usdPerDay: 5 } } } },
      { spent: async () => ({ machineMicros: undefined, byProjectMicros: new Map([[OTHER_PROJECT, 1.5]]) }) },
    );
    const report = await r.planner.tick();
    expect(report.failed).toEqual(['F1']);
    expect(stageOf(r, 'F9')).toBe('work');
    expect(report.plan?.assign).toEqual([]);
    expect(report.closed).toEqual([
      { project: OTHER_PROJECT, why: 'what was spent today in it is not a figure the scheduler can hold' },
    ]);
    expect(r.warnings.join(' ')).toContain(`the planner left project ${OTHER_PROJECT} alone`);
  });

  test('a preemption that touches a project left alone is not shown', async () => {
    const r = rig(
      [named('F1', { emergency: true }), inQ('F9', {}, { assignee: 'a' }), named('F2', {}, { assignee: 'b' })],
      { capacity: { machine: { maxRunning: 2 } } },
      damaged({ bad: true }),
    );
    r.set.live.add('a').add('b');
    const report = await r.planner.preview();
    expect(report.plan?.preempt.every(each => each.pause !== 'F9' && each.for !== 'F9')).toBe(true);
    expect(report.plan?.preempt).toEqual([{ pause: 'F2', for: 'F1' }]);
  });
});

describe('the rows a plan is made against', () => {
  test('the local tasks the Work tasks depend on, each once', () => {
    const dep = (id: string) => ({ task: { id }, until: 'done-after' }) as never;
    const tasks = [
      named('F1'),
      named('F2', {}, { dependsOn: [dep('F1'), dep('F1')] }),
      named('F3', {}, { dependsOn: [dep('F1'), dep('F2')] }),
    ];
    expect(dependencyTargets(tasks, new BoardIndex(tasks, MACHINE))).toEqual(['F1', 'F2']);
  });
});
