import { describe, expect, test } from 'bun:test';
import {
  type Task,
  type WorkBlock,
  WorkConfigSchema,
  type WorkIntent,
  type WorkIntentOutcome,
} from '../../../contract/index.ts';
import { configDigestOf } from '../../../daemon/lib/work/intent.ts';
import { MAX_INTENTS_PER_PASS } from '../../../daemon/lib/work/planner.ts';
import type { SpentToday } from '../../../daemon/lib/work/to-scheduler.ts';
import { BoardIndex } from '../../../daemon/lib/board/index.ts';
import type { PlannerPorts } from '../../../daemon/lib/work/planner.ts';
import { MACHINE, NOW, OTHER_PROJECT, PROJECT } from '../../support/board.ts';

import { rig, named, stageOf, MOVED, LATER, damaged } from '../../support/work-plan-rig.ts';

describe('the plan, as a reading', () => {
  test('previews who would start, and writes nothing', async () => {
    const r = rig([named('F1'), named('F2', { deadline: NOW })]);
    const report = await r.planner.preview();
    expect(report.plan?.assign).toEqual([{ card: 'F1', to: 'helper' }]);
    expect(report.failed).toEqual(['F2']);
    expect(report.plan?.failed).toEqual([]);
    expect(r.writes).toEqual([]);
    expect(stageOf(r, 'F2')).toBe('work');
    // the next tick would fail F2: the report says so, and nothing was written
    expect(report).toMatchObject({ at: LATER, failed: ['F2'], stalled: [], resumed: [], refused: [] });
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

describe('one capacity rule keyed by the active runs (the helper, the builder or fixer and the reviewers of a make task that kept a run)', () => {
  const weighed = (weights: Record<string, number>, seen: string[][] = []) => ({
    dispatching: true,
    startFerrets: async (tasks: readonly string[]) => {
      seen.push([...tasks]);
      return new Map<string, number>(Object.entries(weights).filter(([id]) => tasks.includes(id)));
    },
  });

  test('a make or watch task nobody holds waits with its reason and takes NO place: the task behind it starts (cap 1, urgent make F12 + find-out F14)', async () => {
    const r = rig(
      [named('F12', { kind: 'make', priority: 'urgent' }), named('F14', { kind: 'find-out' })],
      { capacity: { defaultProject: { maxRunning: 1 }, machine: { maxRunning: 1 } } },
      weighed({}),
    );
    for (let tick = 0; tick < 3; tick += 1) {
      const report = await r.planner.preview();
      expect(report.plan?.assign).toEqual([{ card: 'F14', to: 'helper' }]);
      expect(report.plan?.stalled).toEqual([{ card: 'F12', code: 'lead', why: expect.stringContaining('lead’s own') }]);
    }
    const watch = rig(
      [named('F12', { kind: 'watch' }), named('F14', { kind: 'find-out' })],
      { capacity: { defaultProject: { maxRunning: 1 } } },
      weighed({}),
    );
    expect((await watch.planner.preview()).plan?.assign).toEqual([{ card: 'F14', to: 'helper' }]);
  });

  test('the plan the job applies pauses nothing: no start spends a place a pause would free, with both caps and a heavier victim', async () => {
    for (const caps of [
      { defaultProject: { maxRunning: 3 }, machine: { maxRunning: 12 } },
      { defaultProject: { maxRunning: 12 }, machine: { maxRunning: 3 } },
    ]) {
      const r = rig(
        [
          named('F12', { kind: 'make', priority: 'low' }, { assignee: 'h-1' }),
          named('F13', { kind: 'find-out', emergency: true }),
          named('F14', { kind: 'find-out' }),
          named('F15', { kind: 'find-out' }),
        ],
        { capacity: caps },
        weighed({ F12: 3 }),
      );
      r.set.live.add('h-1');
      const report = await r.planner.preview();
      expect(report.plan?.preempt).toEqual([]);
      expect(report.plan?.assign).toEqual([]);
      expect(report.plan?.stalled.map(each => each.card)).toEqual(['F13', 'F14', 'F15']);
    }
    // a plain reading (no dispatcher) still says who WOULD be paused
    const reading = rig(
      [
        named('F12', { kind: 'find-out', priority: 'low' }, { assignee: 'h-1' }),
        named('F13', { kind: 'find-out', emergency: true }),
      ],
      { capacity: { defaultProject: { maxRunning: 1 }, machine: { maxRunning: 12 } } },
    );
    reading.set.live.add('h-1');
    expect((await reading.planner.preview()).plan?.preempt).toEqual([{ pause: 'F12', for: 'F13' }]);
  });

  test('three ready children under an active run held by a lead never start past the cap, however many ticks pass (project and machine 3)', async () => {
    for (const caps of [
      { defaultProject: { maxRunning: 3 }, machine: { maxRunning: 12 } },
      { defaultProject: { maxRunning: 12 }, machine: { maxRunning: 3 } },
    ]) {
      const kids = ['F13', 'F14', 'F15'].map(id => named(id, { kind: 'find-out' }, { parent: { id: 'F12' } as never }));
      const r = rig(
        [named('F12', { kind: 'make' }, { assignee: 'lead' }), ...kids],
        { capacity: caps },
        weighed({ F12: 3 }),
      );
      r.set.live.add('lead');
      for (let tick = 0; tick < 2; tick += 1) {
        const report = await r.planner.preview();
        expect(report.plan?.assign).toEqual([]);
      }
    }
  });

  test('two active runs sharing one holder keep their own places (caps 4: the holder and four pending roles)', async () => {
    const r = rig(
      [
        named('F12', { kind: 'make' }, { assignee: 'h-1' }),
        named('F13', { kind: 'make' }, { assignee: 'h-1' }),
        named('F14', { kind: 'find-out' }),
      ],
      { capacity: { defaultProject: { maxRunning: 4 }, machine: { maxRunning: 4 } } },
      weighed({ F12: 3, F13: 3 }),
    );
    r.set.live.add('h-1');
    const report = await r.planner.preview();
    expect(report.plan?.assign).toEqual([]);
    expect(report.plan?.stalled.map(each => each.card)).toEqual(['F14']);
  });

  test('only a make task at work (held or not), or stalled and going back to work, is weighed: a watch, a built or a parked one is not asked about', async () => {
    const seen: string[][] = [];
    const r = rig(
      [
        named('F1', { kind: 'make' }, { assignee: 'h-1' }),
        named('F2', { kind: 'make' }, { assignee: 'gone' }),
        named('F3', { kind: 'watch' }),
        named('F4', { kind: 'make', stage: 'built' }),
        named('F5', { kind: 'make' }),
        named('F6', { kind: 'make', stage: 'stalled', resumeTo: 'work' }),
        named('F7', { kind: 'make', stage: 'stalled', resumeTo: 'spec' }),
      ],
      {},
      weighed({}, seen),
    );
    r.set.live.add('h-1');
    await r.planner.preview();
    expect(seen).toEqual([['F1', 'F2', 'F5', 'F6']]);
  });

  test('a make task a live helper holds keeps its WHOLE start weight reserved, tick after tick, until its run ends (cap 3 is never 4)', async () => {
    const weights: Record<string, number> = { F1: 3 };
    const r = rig(
      [
        named('F1', { kind: 'make' }, { assignee: 'h-1' }),
        named('F2', { kind: 'find-out' }),
        named('F3', { kind: 'find-out' }),
      ],
      { capacity: { defaultProject: { maxRunning: 3 } } },
      weighed(weights),
    );
    r.set.live.add('h-1');
    // the helper runs, its builder and reviewer are not launched yet: two ticks hand them to no other task
    for (let tick = 0; tick < 2; tick += 1) {
      const report = await r.planner.preview();
      expect(report.plan?.assign).toEqual([]);
      expect(report.plan?.stalled.map(each => each.card)).toEqual(['F2', 'F3']);
    }
    // the run ends: the taker no longer knows a weight, so the helper holds one slot and two tasks fit
    delete weights.F1;
    const after = await r.planner.preview();
    expect(after.plan?.assign.map(each => each.card)).toEqual(['F2', 'F3']);
  });

  test('the roles that already run are part of the reservation, never added to it (helper + builder + reviewer is 3)', async () => {
    const r = rig(
      [named('F1', { kind: 'make' }, { assignee: 'h-1' }), named('F2', { kind: 'find-out' })],
      { capacity: { defaultProject: { maxRunning: 3 } } },
      weighed({ F1: 3 }),
    );
    r.set.live.add('h-1');
    // the builder runs, the reviewer is still to launch: 3 are held, so the cap of 3 is full
    r.set.roles.set('F1', 1);
    const one = await r.planner.preview();
    expect(one.plan?.assign).toEqual([]);
    expect(one.plan?.stalled.map(each => each.card)).toEqual(['F2']);
    // both run: still 3, never 4
    r.set.roles.set('F1', 2);
    expect((await r.planner.preview()).plan?.stalled.map(each => each.card)).toEqual(['F2']);
  });

  test('E6h item 1: a reviewer of a CLOSED round still holds its place but does not fill the next round’s reservation: another task never takes the places the next round will launch', async () => {
    // cap 4: the make task F1 weighs 3 (helper + builder + 1 reviewer); the helper and ONE closed-round reviewer run, nothing of the open round yet
    const r = rig(
      [named('F1', { kind: 'make' }, { assignee: 'h-1' }), named('F2', { kind: 'find-out' })],
      { capacity: { defaultProject: { maxRunning: 4 } } },
      weighed({ F1: 3 }),
    );
    r.set.live.add('h-1');
    r.set.roles.set('F1', 1);
    r.set.closed.set('F1', 1);
    // held: helper + the closed reviewer = 2; reserved for the next round: 3 - 1 (the helper alone) = 2; 4 of 4: F2 waits
    const closed = await r.planner.preview();
    expect(closed.plan?.assign).toEqual([]);
    expect(closed.plan?.stalled.map(each => each.card)).toEqual(['F2']);
    // the same reviewer in the OPEN round fills the reservation (helper + reviewer held = 2, 1 still to launch = 3 of 4): F2 starts
    r.set.closed.clear();
    expect((await r.planner.preview()).plan?.assign).toEqual([{ card: 'F2', to: 'helper' }]);
  });

  test('nothing ready is no question, and no source at all is one ferret each', async () => {
    const seen: string[][] = [];
    await rig([named('F1', { kind: 'find-out' })], {}, weighed({}, seen)).planner.preview();
    expect(seen).toEqual([]);
    const none = await rig([named('F1', { kind: 'make' })], {
      capacity: { defaultProject: { maxRunning: 1 } },
    }).planner.preview();
    expect(none.plan?.assign).toEqual([{ card: 'F1', to: 'helper' }]);
  });

  test('with dispatch OFF the plan is a plain reading as before dispatch existed: no taker is asked, nothing is reserved, an unheld make is assigned, an emergency names its victim', async () => {
    const seen: string[][] = [];
    const base = {
      startFerrets: async (tasks: readonly string[]) => (seen.push([...tasks]), new Map<string, number>([['F12', 3]])),
    };
    const off = rig(
      [
        named('F12', { kind: 'make', priority: 'low' }, { assignee: 'h-1' }),
        named('F13', { kind: 'make' }),
        named('F14', { kind: 'find-out', emergency: true }),
      ],
      { dispatch: 'off', capacity: { defaultProject: { maxRunning: 3 } } },
      { ...base, dispatching: true },
    );
    off.set.live.add('h-1');
    const report = await off.planner.preview();
    expect(seen).toEqual([]);
    expect(report.dispatchMode).toBe('off');
    expect(report.plan?.assign.map(each => each.card)).toEqual(['F14', 'F13']);
    expect(report.plan?.stalled).toEqual([]);
    // with no dispatcher wired at all the mode is off even when the file says on
    const bare = rig([named('F1')], { dispatch: 'on' });
    expect((await bare.planner.preview()).dispatchMode).toBe('off');
    const wired = rig([named('F1')], {}, { dispatching: true });
    expect((await wired.planner.preview()).dispatchMode).toBe('on');
  });

  test('a source that cannot answer leaves capacity unknown: nothing is planned on a guess of one ferret', async () => {
    const r = rig(
      [named('F1', { kind: 'make' })],
      {},
      {
        dispatching: true,
        startFerrets: async () => {
          throw new Error('the runs store is down');
        },
      },
    );
    const report = await r.planner.preview();
    expect(report.plan).toBeNull();
    expect(report.problem).toContain('start weights unknown');
    expect(report.problem).toContain('the runs store is down');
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
    // F1's round (3 ferrets) and its assignee are four distinct ferrets under a cap of 3
    r.set.roles.set('F1', 3);
    expect((await r.planner.tick()).stalled).toEqual(['F2']);
    // the round shrinks to 2: with the assignee that is the cap exactly, so F2 still waits
    r.set.roles.set('F1', 2);
    expect((await r.planner.tick()).resumed).toEqual([]);
    r.set.roles.set('F1', 1);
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
      candidates: async () => [seen],
      board: async () => ({ tasks: [seen], index: new BoardIndex([seen], MACHINE), revision: 1 }),
    });

  test('a deadline postponed between the plan and the write is not failed', async () => {
    const seen = named('F1', { deadline: NOW });
    const stored = named('F1', { deadline: '2026-12-01T00:00:00.000Z' });
    const r = stale(seen, stored);
    const report = await r.planner.tick();
    // the plan was read from the row it SAW (overdue); the write re-reads the stored row, where the deadline is ahead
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
    for (const stage of ['done', 'built', 'proven'] as const) {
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

describe('with dispatch off the spend figures are the recorded spend alone (base parity)', () => {
  // one live holder, $0.50 recorded, $0.50 minimum, $1.00 limit: the base assigns F2; the live-ferret cost is only for a plan a dispatcher acts on
  const holder = () => named('F1', { stage: 'work' }, { assignee: 'a' });
  const scopes = [
    ['project', { capacity: { projects: { [PROJECT]: { usdPerDay: 1 } } }, minCostUsd: 0.5 }],
    ['machine', { capacity: { machine: { usdPerDay: 1 } }, minCostUsd: 0.5 }],
  ] as const;

  test.each(scopes)('the %s limit assigns the next task, and the tick writes no stall', async (_scope, config) => {
    const r = rig([holder(), named('F2')], config, {
      spent: async () => ({ machineMicros: 500_000, byProjectMicros: new Map([[PROJECT, 500_000]]) }),
    });
    r.set.live.add('a');
    const report = await r.planner.tick();
    expect(report.plan?.assign.map(each => each.card)).toEqual(['F2']);
    expect(report.plan?.stalled).toEqual([]);
    expect(r.tasks.get('F2')?.work?.stage).toBe('work');
    expect(r.tasks.get('F2')?.history.some(event => event.type === 'note')).toBe(false);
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

  test('a deadline needs no triage record; both tasks fail', async () => {
    const r = rig([
      { ...named('F1', { deadline: NOW }), work: { kind: 'make', stage: 'work', deadline: NOW } },
      named('F2', { deadline: NOW }),
    ]);
    const report = await r.planner.tick();
    expect(report.failed).toEqual(['F1', 'F2']);
    expect(report.refused).toEqual([]);
  });

  test('a write that throws is said once and the others go on', async () => {
    const r = rig(
      [named('F1', { deadline: NOW }), named('F2', { deadline: NOW })],
      {},
      {
        write: (async id => {
          if (id === 'F1') throw new Error('database is locked');
          return 'same';
        }) as PlannerPorts['write'],
      },
    );
    const report = await r.planner.tick();
    expect(report.refused).toEqual([{ task: 'F1', why: 'it could not be written: database is locked' }]);
    expect(r.warnings).toEqual(['the deadline sweep could not write &F1: database is locked']);
  });

  test('a write that throws something that is not an error is still said', async () => {
    const r = rig([named('F1', { deadline: NOW })], {}, { write: async () => Promise.reject('plain') });
    await r.planner.tick();
    expect(r.warnings).toEqual(['the deadline sweep could not write &F1: plain']);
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

test('capacity writes still require triage and report its absence', async () => {
  const r = rig([named('F1'), named('F2', { triage: undefined })], { capacity: { defaultProject: { maxRunning: 1 } } });
  const report = await r.planner.tick();
  expect(report.stalled).toEqual([]);
  expect(report.refused).toEqual([{ task: 'F2', why: 'it has no triage record to read its moves from' }]);
  expect(stageOf(r, 'F2')).toBe('work');
});

describe('one agent per unit (W1, E6h): the SCHEDULER admits one step per unit and hands it to the unit’s idle agent', () => {
  const claim = (id: string, files: string[], work: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task => ({
    ...named(id, { kind: 'find-out', ...work }),
    files,
    ...over,
  });
  const cap = (running: number) => ({
    capacity: { defaultProject: { maxRunning: running }, machine: { maxRunning: running } },
  });
  const ownerBlock = [
    { kind: 'owner-action', on: null, freedBy: 'approved', since: NOW, note: 'waiting for the owner' },
  ] as never;
  const agentsAllowed = { dispatching: true, mayContinue: async () => true };

  test('N ready disjoint units start N agents up to the cap, the rest wait for a place', async () => {
    const tasks = [claim('F1', ['a']), claim('F2', ['b']), claim('F3', ['c']), claim('F4', ['d'])];
    const roomy = await rig(tasks, cap(8), { dispatching: true }).planner.preview();
    expect(roomy.plan?.assign.map(each => each.card)).toEqual(['F1', 'F2', 'F3', 'F4']);
    const tight = await rig(tasks, cap(2), { dispatching: true }).planner.preview();
    expect(tight.plan?.assign.map(each => each.card)).toEqual(['F1', 'F2']);
    expect(tight.plan?.stalled.map(each => each.card)).toEqual(['F3', 'F4']);
  });

  test('two ready steps of ONE unit start ONE agent: the second waits for the first, with the unit code', async () => {
    const report = await rig([claim('F1', ['a']), claim('F2', ['a'])], cap(8), { dispatching: true }).planner.preview();
    expect(report.plan?.assign).toEqual([{ card: 'F1', to: 'helper' }]);
    expect(report.plan?.stalled).toEqual([{ card: 'F2', code: 'unit', why: expect.stringContaining('unit-F1') }]);
  });

  test('a blocked first step does not hide a ready one behind it: the unit is taken by the step the plan ADMITS (W1 r1 2)', async () => {
    const report = await rig([claim('F1', ['a'], {}, { worldBlocks: ownerBlock }), claim('F2', ['a'])], cap(8), {
      dispatching: true,
    }).planner.preview();
    expect(report.plan?.assign).toEqual([{ card: 'F2', to: 'helper' }]);
  });

  test('a unit a live ferret works admits no other step', async () => {
    const r = rig([claim('F1', ['a'], {}, { assignee: 'h1' }), claim('F2', ['a'])], cap(8), { dispatching: true });
    r.set.live.add('h1');
    const report = await r.planner.preview();
    expect(report.plan?.assign).toEqual([]);
    expect(report.plan?.stalled).toEqual([{ card: 'F2', code: 'unit', why: expect.stringContaining('unit-F1') }]);
  });

  test('the unit’s idle agent takes the next step: no new ferret and no new place, even with one place in all', async () => {
    const r = rig(
      [claim('F1', ['a'], { stage: 'built' }, { assignee: 'h1' }), claim('F2', ['a']), claim('F3', ['z'])],
      cap(1),
      agentsAllowed,
    );
    r.set.live.add('h1');
    const report = await r.planner.preview();
    expect(report.continues).toEqual([{ task: 'F2', ferret: 'h1' }]);
    expect(report.plan?.assign).toEqual([]);
    expect(report.plan?.stalled.map(each => each.card)).toEqual(['F3']);
  });

  test('a continuation passes every gate a start does: an open block, a scope that may run nothing, and a spent budget stall it (W1 r1 2)', async () => {
    const built = claim('F1', ['a'], { stage: 'built' }, { assignee: 'h1' });
    const blocked = rig([built, claim('F2', ['a'], {}, { worldBlocks: ownerBlock })], cap(8), agentsAllowed);
    blocked.set.live.add('h1');
    expect((await blocked.planner.preview()).continues).toEqual([]);
    const none = rig([built, claim('F2', ['a'])], cap(0), agentsAllowed);
    none.set.live.add('h1');
    const noneReport = await none.planner.preview();
    expect(noneReport.continues).toEqual([]);
    expect(noneReport.plan?.stalled.map(each => each.card)).toEqual(['F2']);
    const spent = rig([built, claim('F2', ['a'])], { capacity: { machine: { usdPerDay: 0 } } }, agentsAllowed);
    spent.set.live.add('h1');
    expect((await spent.planner.preview()).continues).toEqual([]);
  });

  test('an agent takes ONE step per plan, even when it is idle in two disjoint units (W1 r1 5)', async () => {
    const r = rig(
      [
        claim('F1', ['a'], { stage: 'built' }, { assignee: 'h1' }),
        claim('F2', ['a']),
        claim('F3', ['b'], { stage: 'built' }, { assignee: 'h1' }),
        claim('F4', ['b']),
      ],
      cap(8),
      agentsAllowed,
    );
    r.set.live.add('h1');
    const report = await r.planner.preview();
    expect(report.continues).toEqual([{ task: 'F2', ferret: 'h1' }]);
    expect(report.plan?.assign).toEqual([{ card: 'F4', to: 'helper' }]);
  });

  test('an agent that may not take the step (the lead, or no live helper) is no agent: the step starts a new helper (W1 r1 5)', async () => {
    const r = rig([claim('F1', ['a'], { stage: 'built' }, { assignee: 'lead' }), claim('F2', ['a'])], cap(8), {
      dispatching: true,
      mayContinue: async () => false,
    });
    r.set.live.add('lead');
    const report = await r.planner.preview();
    expect(report.continues).toEqual([]);
    expect(report.plan?.assign).toEqual([{ card: 'F2', to: 'helper' }]);
  });

  test('the agent of a FINISHED predecessor takes the step: a task that completed work -> done is in no unit (W1 r1 5)', async () => {
    const done = claim('F1', ['a'], { stage: 'done' }, { assignee: 'h1' });
    const next = claim('F2', ['a'], {}, { dependsOn: [{ task: { id: 'F1' }, until: 'shipped' }] as never });
    const r = rig([done, next], cap(8), { ...agentsAllowed, taskById: async id => (id === 'F1' ? done : undefined) });
    r.set.live.add('h1');
    const report = await r.planner.preview();
    expect(report.continues).toEqual([{ task: 'F2', ferret: 'h1' }]);
  });

  test('the units are W2’s: a proven bridge task that the open board does not show still joins its two neighbours into ONE unit (W1 r1 4)', async () => {
    const f2 = claim('F2', ['a']);
    const f3 = claim('F3', ['b']);
    const bridge = claim('F1', ['a', 'b'], { stage: 'proven' });
    const r = rig([f2, f3], cap(8), { dispatching: true, eligible: async () => [bridge, f2, f3] });
    const report = await r.planner.preview();
    expect(report.plan?.assign).toEqual([{ card: 'F2', to: 'helper' }]);
    expect(report.plan?.stalled).toEqual([{ card: 'F3', code: 'unit', why: expect.stringContaining('unit-F1') }]);
  });

  test('an eligible set that cannot be read holds the whole dispatch plan', async () => {
    const r = rig([claim('F1', ['a']), claim('F2', ['a'])], cap(8), {
      dispatching: true,
      eligible: async () => {
        throw new Error('store down');
      },
    });
    const report = await r.planner.preview();
    expect(report.plan).toBeNull();
    expect(r.warnings.join(' ')).toContain('store down');
  });

  test('with dispatch off the plan is the plain reading: both steps of a unit are assigned, and nothing continues', async () => {
    const report = await rig([claim('F1', ['a']), claim('F2', ['a'])], cap(8)).planner.preview();
    expect(report.plan?.assign.map(each => each.card)).toEqual(['F1', 'F2']);
    expect(report.continues).toEqual([]);
  });
});

describe('E6h (r8 3): the lead-wait applies to a genuinely unassigned make or watch task only', () => {
  test.each(['make', 'watch'] as const)(
    'a %s task whose stored assignee is not live is ASSIGNED (the holder decision handles the ended helper); an unassigned one waits',
    async kind => {
      const r = rig(
        [named('F12', { kind, launches: 1 }, { assignee: 'gone' }), named('F14', { kind })],
        { capacity: { defaultProject: { maxRunning: 4 }, machine: { maxRunning: 4 } } },
        { dispatching: true },
      );
      const report = await r.planner.preview();
      expect(report.plan?.assign.map(each => each.card)).toEqual(['F12']);
      expect(report.plan?.stalled).toEqual([{ card: 'F14', code: 'lead', why: expect.stringContaining('lead’s own') }]);
    },
  );
});

describe('E6h (r9 1): the plan and the mode it reports come from ONE reading of the config', () => {
  test('a config that turns off right after the plan was made is still reported as the mode the plan was made under', async () => {
    const on = WorkConfigSchema.parse({ dispatch: 'on' });
    const off = WorkConfigSchema.parse({ dispatch: 'off' });
    let reads = 0;
    const r = rig(
      [named('F1', { kind: 'find-out' })],
      {},
      { dispatching: true, work: () => (reads++ === 0 ? on : off) },
    );
    const report = await r.planner.preview();
    expect(report.dispatchMode).toBe('on');
    expect(report.plan?.assign).toEqual([{ card: 'F1', to: 'helper' }]);
  });
});

describe('E6h-v2: a refusal is a fact the planner reads, not a gate it asks', () => {
  const ONE = { capacity: { defaultProject: { maxRunning: 1 }, machine: { maxRunning: 1 } } };
  /** A task whose latest intent was closed as refused, decided against `config`. */
  const refused = (
    id: string,
    over: Partial<WorkIntent> = {},
    config: unknown = ONE,
    outcome: Partial<WorkIntentOutcome> = {},
  ) =>
    named(id, {
      kind: 'find-out',
      priority: 'urgent',
      intent: {
        id: 1,
        kind: 'start',
        key: `work:${id}:1`,
        config: configDigestOf(WorkConfigSchema.parse({ dispatch: 'on', ...(config as object) })),
        attempt: 0,
        outcome: { kind: 'refused', code: 'no-lead', why: 'it has no topic lead', after: 99, ...outcome } as never,
        ...over,
      },
    });

  test('an urgent task whose start was refused waits with the start code, and the startable task behind it gets the only place', async () => {
    const r = rig([refused('F12'), named('F14', { kind: 'find-out' })], ONE, { dispatching: true });
    const report = await r.planner.preview();
    expect(report.plan?.assign).toEqual([{ card: 'F14', to: 'helper' }]);
    expect(report.plan?.stalled).toEqual([
      { card: 'F12', code: 'start', why: 'it cannot be started: it has no topic lead' },
    ]);
  });

  test('the refusal stands until the fact it names changes: the config moved, a person moved the task, or the source says it is cleared', async () => {
    // a different config than the intent was decided against: the refusal no longer stands
    const changed = await rig([refused('F12', { config: 'another-config' })], ONE, {
      dispatching: true,
    }).planner.preview();
    expect(changed.plan?.assign).toEqual([{ card: 'F12', to: 'helper' }]);
    const cleared = await rig([refused('F12')], ONE, {
      dispatching: true,
      refusalCleared: async () => true,
    }).planner.preview();
    expect(cleared.plan?.assign).toEqual([{ card: 'F12', to: 'helper' }]);
    const standing = await rig([refused('F12')], ONE, {
      dispatching: true,
      refusalCleared: async () => false,
    }).planner.preview();
    expect(standing.plan?.assign).toEqual([]);
  });

  test('a refusal the source cannot answer for still stands, and a runtime refusal (start-refused) is never cleared by a fact', async () => {
    const down = await rig([refused('F12')], ONE, {
      dispatching: true,
      refusalCleared: async () => Promise.reject(new Error('down')),
    }).planner.preview();
    expect(down.plan?.assign).toEqual([]);
    const runtime = await rig([refused('F12', {}, ONE, { code: 'start-refused', why: 'a runtime refused' })], ONE, {
      dispatching: true,
      refusalCleared: async () => true,
    }).planner.preview();
    expect(runtime.plan?.assign).toEqual([]);
  });
});

describe('E6h-v2: the planner COMMITS what it decided, as intents, in its reversible chain', () => {
  const cap = (running: number) => ({
    capacity: { defaultProject: { maxRunning: running }, machine: { maxRunning: running } },
  });
  const claim = (id: string, files: string[], work: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task =>
    named(id, { kind: 'find-out', ...work }, { files, ...over });
  const intentOf = (r: ReturnType<typeof rig>, id: string) => r.tasks.get(id)?.work?.intent;

  test('a ready task gets ONE start intent (the next id, its key, the config digest), and a second tick adds none while it is open', async () => {
    const r = rig([claim('F1', ['a'])], cap(4), { dispatching: true });
    const first = await r.planner.tick();
    expect(first.intents).toEqual([{ task: 'F1', kind: 'start' }]);
    expect(intentOf(r, 'F1')).toMatchObject({ id: 1, kind: 'start', key: 'work:F1:1', attempt: 0 });
    const second = await r.planner.tick();
    expect(second.intents).toEqual([]);
    expect(intentOf(r, 'F1')?.id).toBe(1);
  });

  test('a preview reports the intents a tick would commit and writes none', async () => {
    const r = rig([claim('F1', ['a'])], cap(4), { dispatching: true });
    const report = await r.planner.preview();
    expect(report.intents).toEqual([{ task: 'F1', kind: 'start' }]);
    expect(intentOf(r, 'F1')).toBeUndefined();
  });

  test('with dispatch off the planner commits no intent at all', async () => {
    const r = rig([claim('F1', ['a'])], cap(4));
    expect((await r.planner.tick()).intents).toEqual([]);
    expect(intentOf(r, 'F1')).toBeUndefined();
  });

  test('a pass commits at most MAX_INTENTS_PER_PASS: a bug cannot start a crowd', async () => {
    const r = rig(
      Array.from({ length: 12 }, (_, index) => claim(`F${String(index + 1)}`, [`${String(index)}.ts`])),
      cap(20),
      { dispatching: true },
    );
    const report = await r.planner.tick();
    expect(report.intents.length).toBeGreaterThan(0);
    expect(report.intents.length).toBeLessThanOrEqual(MAX_INTENTS_PER_PASS);
  });

  test('a board read made while dispatch was off, under a config that is on now, plans nothing: it is planned again next tick', async () => {
    const tasks = [claim('F1', ['a'])];
    const r = rig(tasks, cap(4), {
      dispatching: true,
      board: async () => ({ tasks, index: new BoardIndex(tasks, MACHINE), revision: 0, dispatchMode: 'off' as const }),
    });
    const report = await r.planner.preview();
    expect(report.plan).toBeNull();
    expect(report.problem).toContain('dispatch changed during the board read');
  });

  test('a task the planner cannot decide for (its holder’s end is unreadable) is said once and never stops the others', async () => {
    const r = rig([claim('F1', ['a'], {}, { assignee: 'gone' }), claim('F2', ['b'])], cap(4), {
      dispatching: true,
      holderEnd: async () => Promise.reject(new Error('ferrets is down')),
    });
    const report = await r.planner.tick();
    expect(r.warnings.join(' ')).toContain('could not decide what to do for &F1');
    expect(report.intents).toEqual([{ task: 'F2', kind: 'start' }]);
  });

  test('a unit’s next step goes to its agent as a continue intent naming that ferret', async () => {
    const r = rig([claim('F1', ['a'], { stage: 'built' }, { assignee: 'h1' }), claim('F2', ['a'])], cap(8), {
      dispatching: true,
      mayContinue: async () => true,
    });
    r.set.live.add('h1');
    const report = await r.planner.tick();
    expect(report.intents).toEqual([{ task: 'F2', kind: 'continue' }]);
    expect(intentOf(r, 'F2')).toMatchObject({ kind: 'continue', key: 'work-next:F2:1', ferret: 'h1' });
  });

  test('the holder rule applies to a unit’s next step too: a step whose last helper finished goes back to its lead, never to the unit’s agent', async () => {
    const r = rig(
      [claim('F1', ['a'], { stage: 'built' }, { assignee: 'h1' }), claim('F2', ['a'], {}, { assignee: 'h-done' })],
      cap(8),
      { dispatching: true, mayContinue: async () => true, holderEnd: async () => 'completed' as never },
    );
    r.set.live.add('h1');
    const report = await r.planner.tick();
    expect(report.intents).toEqual([{ task: 'F2', kind: 'hand-back' }]);
    expect(r.tasks.get('F2')?.work?.stage).toBe('parked');
    expect(r.tasks.get('F2')?.assignee).toBeNull();
    expect(intentOf(r, 'F2')).toBeUndefined();
  });

  test('a spend limit whose figure could not be read commits NO intent: a ferret is never launched on a guess', async () => {
    const r = rig(
      [claim('F1', ['a'])],
      { ...cap(4), capacity: { ...cap(4).capacity, machine: { maxRunning: 4, usdPerDay: 5 } } },
      {
        dispatching: true,
        spent: async () => {
          throw new Error('usage is down');
        },
      },
    );
    const report = await r.planner.tick();
    expect(report.spendUnread).toBe(true);
    expect(report.intents).toEqual([]);
    expect(intentOf(r, 'F1')).toBeUndefined();
  });
});
