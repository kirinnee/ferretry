import { describe, expect, test } from 'bun:test';
import { type Task, type WorkBlock, type WorkConfig, WorkConfigSchema } from '../../../contract/index.ts';
import { BoardIndex } from '../../../daemon/lib/board/index.ts';
import { type PlannerPorts, WorkPlanner } from '../../../daemon/lib/work/planner.ts';
import { lanes, MACHINE, NOW, PROJECT } from '../../support/board.ts';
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
  };
  const ports: PlannerPorts = {
    board: async () => ({ tasks: [...map.values()], index: new BoardIndex([...map.values()], MACHINE) }),
    laneSets: async () => new Map([[PROJECT, lanes(PROJECT)]]),
    live: async () => set.live,
    roles: async () => set.roles,
    asks: async () => new Map(),
    spent: async () => ({ machine: 1, byProject: new Map([[PROJECT, 1]]) }),
    work: () => set.work,
    write: async (id, decide) => {
      writes.push(id);
      const out = await decide(map.get(id));
      if (out.task !== null) map.set(id, out.task);
      return out.result;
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
          return { machine: 99, byProject: new Map() };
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
          return { machine: undefined, byProject: new Map([[PROJECT, 1]]) };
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
          return { machine: 1, byProject: new Map() };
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
        spent: async () => ({ machine: undefined, byProject: new Map([[PROJECT, 4.5]]) }),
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

describe('what cannot be planned or written is said, never thrown', () => {
  test('a board that cannot be read as a schedule gives no plan and the reason', async () => {
    const dup = named('F1');
    const r = rig([dup], {}, { board: async () => ({ tasks: [dup, dup], index: new BoardIndex([dup], MACHINE) }) });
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
    expect(report.failed).toEqual([]);
    expect(report.refused).toHaveLength(1);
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
