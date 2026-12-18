import { describe, expect, test } from 'bun:test';
import type { Task, WorkBlock } from '../../../contract/index.ts';
import { BoardError, BoardIndex } from '../../../daemon/lib/board/index.ts';
import { lanes, MACHINE, NOW, OTHER_PROJECT, PROJECT } from '../../support/board.ts';

import { rig, named, stageOf, MOVED, LATER, type Rig, damaged } from '../../support/work-plan-rig.ts';

describe('a deadline passed: failed', () => {
  test('writes failed once, with the reason, and a second tick writes nothing', async () => {
    const r = rig([named('F1', { deadline: NOW })]);
    const first = await r.planner.tick();
    expect(first.failed).toEqual(['F1']);
    expect(stageOf(r, 'F1')).toBe('failed');
    expect(r.tasks.get('F1')?.history.at(-1)).toMatchObject({
      type: 'note',
      text: `Deadline ${NOW} passed; failed as of ${LATER}.`,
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

describe("a fail reads only the task's own row: a deadline overrides every wait", () => {
  const dep = [{ task: { id: 'F1' }, until: 'done-after' }] as never;
  const overdue = (over: Partial<Task> = {}, work: Partial<WorkBlock> = {}) =>
    named('F2', { deadline: NOW, ...work }, { dependsOn: dep, ...over });
  const block = { kind: 'someone-else', on: null, freedBy: 'outside-reply', since: NOW, note: 'vendor' } as never;
  const noteOf = (r: Rig, id: string) => ((r.tasks.get(id) as Task).history.at(-1) as { text: string }).text;

  test('a task waiting on an open dependency fails past its deadline, and the note depends only on the row', async () => {
    const r = rig([named('F1'), overdue()]);
    const report = await r.planner.tick();
    expect(report.failed).toEqual(['F2']);
    expect(stageOf(r, 'F2')).toBe('failed');
    expect(noteOf(r, 'F2')).toBe(`Deadline ${NOW} passed; failed as of ${LATER}.`);
  });

  test('a stalled task past its deadline fails regardless of its slot or world block', async () => {
    const r = rig([overdue({ dependsOn: [], worldBlocks: [block] }, { stage: 'stalled', resumeTo: 'work' })]);
    expect((await r.planner.tick()).failed).toEqual(['F2']);
    expect(noteOf(r, 'F2')).toBe(`Deadline ${NOW} passed; failed as of ${LATER}.`);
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
    expect(report.refused).toEqual([
      { task: 'F1', why: 'it could not be written: the task changed while you were writing it' },
    ]);
    expect(r.warnings).toHaveLength(1);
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
    // the picture could not be read, so the reason is read from the task's own row: wait detail is irrelevant to the note
    expect(((r.tasks.get('F3') as Task).history.at(-1) as { text: string }).text).toBe(
      `Deadline ${NOW} passed; failed as of ${LATER}.`,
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
    expect(r.warnings.join(' ')).toContain('deadlines could not be read: rows down');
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
        if (reads >= 2) throw new Error('the board is unavailable');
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

  test('a fail commits before the board is read for planning: the stalls stand on the counter it left', async () => {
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
      expect((task.history.at(-1) as { text: string }).text).toBe(`Deadline ${NOW} passed; failed as of ${LATER}.`);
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

  test('P3: preview is read-only; the sweep fails a stalled-to-spec task before planning', async () => {
    const r = rig([named('F1', { stage: 'stalled', resumeTo: 'spec', deadline: NOW })]);
    expect((await r.planner.preview()).plan?.failed).toEqual([]);
    expect(r.writes).toEqual([]);
    expect((await r.planner.tick()).failed).toEqual(['F1']);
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
    expect(text).toBe(`Deadline ${NOW} passed; failed as of ${LATER}.`);
  });

  test('the largest dependency list (128 open dependencies) fails with a note that fits, with a row-only note', async () => {
    const targets = Array.from({ length: 128 }, (_, i) => `F${i + 2}`);
    const dependsOn = targets.map(id => ({ task: { id }, until: 'done-after' })) as never;
    const r = rig([...targets.map(id => named(id)), named('F1', { deadline: NOW }, { dependsOn })]);
    const report = await r.planner.tick();
    expect(report.failed).toEqual(['F1']);
    expect(report.refused).toEqual([]);
    const text = noteOfF1(r);
    expect(text.length).toBeLessThanOrEqual(MAX);
    expect(text).toBe(`Deadline ${NOW} passed; failed as of ${LATER}.`);
  });

  test('a short wait list does not enter the note', async () => {
    const r = rig([named('F1', { deadline: NOW }, { worldBlocks: kinds(3) } as unknown as Partial<Task>)]);
    await r.planner.tick();
    expect(noteOfF1(r)).not.toContain(' more');
    expect(noteOfF1(r)).toBe(`Deadline ${NOW} passed; failed as of ${LATER}.`);
  });
});

describe('the preview shows what the next tick does, and writes nothing', () => {
  const down = (what: string) => async (): Promise<never> => {
    throw new Error(`${what} down`);
  };

  test('it lists the rows the sweep would fail, beside the plan’s own list, and is read-only', async () => {
    const r = rig([
      named('F1', { deadline: NOW }),
      named('F2', { stage: 'stalled', resumeTo: 'spec', deadline: NOW }),
      named('F3'),
    ]);
    const report = await r.planner.preview();
    expect(report.failed).toEqual(['F1', 'F2']);
    // Part D judges only a task waiting for a slot or running: F2 returns to the spec, which is not its phase
    expect(report.plan?.failed).toEqual([{ card: 'F1', why: 'deadline passed' }]);
    expect(r.writes).toEqual([]);
    expect(stageOf(r, 'F1')).toBe('work');
  });

  test('deadlines that cannot be read, and a board that cannot, are both said without failing the preview', async () => {
    const rows = rig([named('F1', { deadline: NOW })], {}, { candidates: down('rows') });
    expect(await rows.planner.preview()).toMatchObject({
      failed: [],
      problem: 'the deadlines could not be read: rows down',
    });
    const both = rig([named('F1', { deadline: NOW })], {}, { candidates: down('rows'), live: down('ferrets') });
    const report = await both.planner.preview();
    expect(report.failed).toEqual([]);
    expect(report.problem).toContain('the deadlines could not be read: rows down; ');
    expect(report.problem).toContain('roster unknown');
  });
});
