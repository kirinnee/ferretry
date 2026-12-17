import { describe, expect, test } from 'bun:test';
import { type Task, type WorkBlock, WorkConfigSchema } from '../../../contract/index.ts';
import { BoardIndex } from '../../../daemon/lib/board/index.ts';
import {
  isWorkTask,
  type PlanFacts,
  stateOfTask,
  toScheduleInput,
  type WorkTask,
} from '../../../daemon/lib/work/to-scheduler.ts';
import { lanes, MACHINE, NOW, OTHER_PROJECT, PROJECT } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';

const id = (task: Task, name: string): Task => ({ ...task, id: name });
const make = (name: string, work: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task =>
  id(workTask(work, over), name);

const facts = (tasks: readonly Task[], over: Partial<PlanFacts> = {}): PlanFacts => ({
  index: new BoardIndex(tasks, MACHINE),
  laneSets: new Map([[PROJECT, lanes(PROJECT)]]),
  live: new Set(),
  roles: new Map(),
  asks: new Map(),
  work: WorkConfigSchema.parse({}),
  spent: { machineMicros: undefined, byProjectMicros: new Map() },
  ...over,
});

const input = (tasks: readonly Task[], over: Partial<PlanFacts> = {}) => {
  const result = toScheduleInput(tasks, facts(tasks, over));
  if (!result.ok) throw new Error(result.error);
  return result.value;
};
const cardOf = (tasks: readonly Task[], name: string, over: Partial<PlanFacts> = {}) =>
  input(tasks, over).cards.find(card => card.id === name)!;

describe('the state of a Work task, derived from its stage and never stored', () => {
  const state = (work: Partial<WorkBlock>, running = false, over: Partial<Task> = {}) =>
    stateOfTask(workTask(work, over) as WorkTask, running);

  test.each([
    ['triage', 'triage'],
    ['discovery', 'discovery'],
    ['spec', 'spec'],
    ['plans', 'spec'],
    ['work', 'ready'],
    ['built', 'built'],
    ['proven', 'built'],
    ['done', 'done'],
    ['parked', 'parked'],
    ['superseded', 'superseded'],
    ['dropped', 'dropped'],
    ['failed', 'failed'],
  ] as const)('stage %s reads as %s', (stage, expected) => {
    expect(state({ stage })).toBe(expected);
  });

  test('a task at work with a live ferret on it is running', () => {
    expect(state({ stage: 'work' }, true)).toBe('running');
  });

  test('a stalled task that returns to work with a live ferret on it is running; one that returns elsewhere is not', () => {
    expect(state({ stage: 'stalled', resumeTo: 'work' }, true)).toBe('running');
    expect(state({ stage: 'stalled', resumeTo: 'spec' }, true)).toBe('parked');
  });

  test('a built task with a live proof is proving', () => {
    expect(state({ stage: 'built', proof: { via: 'watch', since: NOW } })).toBe('proving');
  });

  test('a stalled task that returns to work waits for a slot; one that returns elsewhere is not the scheduler’s', () => {
    expect(state({ stage: 'stalled', resumeTo: 'work' })).toBe('stalled');
    expect(state({ stage: 'stalled', resumeTo: 'spec' })).toBe('parked');
    expect(state({ stage: 'stalled' })).toBe('parked');
  });

  test('a dropped task is dropped whatever its stage says', () => {
    expect(state({ stage: 'work' }, false, { dropped: { reason: 'no', at: NOW } as never })).toBe('dropped');
  });

  test('only a task with a work block is a Work task', () => {
    expect(isWorkTask(workTask())).toBe(true);
    expect(isWorkTask({ ...workTask(), work: undefined })).toBe(false);
  });
});

describe('the scheduler’s cards', () => {
  test('a legacy task (no work block) is no card', () => {
    const legacy = id({ ...workTask(), work: undefined }, 'F9');
    expect(input([legacy, make('F1')]).cards.map(card => card.id)).toEqual(['F1']);
  });

  test('a card never reads as blocked, whatever its blocks say: the blocks decide', () => {
    const waiting = make('F2', {}, { dependsOn: [{ task: { id: 'F1' }, until: 'shipped' }] });
    const cards = input([make('F1'), waiting]).cards;
    expect(cards.every(card => card.state !== ('blocked' as string))).toBe(true);
    expect(cardOf([make('F1'), waiting], 'F2').state).toBe('ready');
  });

  test('an emergency counts only while the task is unfinished', () => {
    expect(cardOf([make('F1', { emergency: true })], 'F1').emergency).toBe(true);
    expect(cardOf([make('F1', { emergency: true, stage: 'done' })], 'F1').emergency).toBe(false);
    expect(cardOf([make('F1', { emergency: true, stage: 'superseded' })], 'F1').emergency).toBe(false);
  });

  test('carries priority, deadline, creation time and project', () => {
    const card = cardOf(
      [make('F1', { priority: 'high', deadline: '2026-11-01T00:00:00.000Z' }, { projectId: OTHER_PROJECT })],
      'F1',
    );
    expect(card).toMatchObject({ priority: 'high', deadline: '2026-11-01T00:00:00.000Z', project: OTHER_PROJECT });
    expect(String(card.createdAt)).toBe(NOW);
    expect(cardOf([make('F2')], 'F2').priority).toBeNull();
    expect(cardOf([make('F2')], 'F2').deadline).toBeNull();
  });

  test('a task with a child is a parent held by the lead; one without is a leaf for a helper', () => {
    const tasks = [make('F1'), make('F2', {}, { parent: { id: 'F1' } })];
    expect(cardOf(tasks, 'F1').leaf).toBe(false);
    expect(cardOf(tasks, 'F2').leaf).toBe(true);
    expect(cardOf(tasks, 'F2').parent).toBe('F1');
  });

  test('a parent on another machine is no parent', () => {
    expect(cardOf([make('F2', {}, { parent: { id: 'F1', machineId: 'elsewhere' } })], 'F2').parent).toBeNull();
  });

  test('a parent that is not a Work task (a legacy or missing one) is read as no parent', () => {
    expect(cardOf([make('F2', {}, { parent: { id: 'GHOST' } })], 'F2').leaf).toBe(true);
  });

  test('a parent ref to another machine never makes a LOCAL task with the same id a non-leaf', () => {
    // Arrange: F2's parent is "F1" on ANOTHER machine; the local F1 is an unrelated task.
    const tasks = [make('F1'), make('F2', {}, { parent: { id: 'F1', machineId: 'elsewhere' } })];

    // Act
    const result = input(tasks);

    // Assert: both are leaves for helpers, and neither is read as holding a child.
    expect(result.cards.map(card => [card.id, card.leaf, card.parent])).toEqual([
      ['F1', true, null],
      ['F2', true, null],
    ]);
  });

  test('a parent ref to THIS machine by name still makes the task a parent', () => {
    const tasks = [make('F1'), make('F2', {}, { parent: { id: 'F1', machineId: MACHINE } })];
    expect(cardOf(tasks, 'F1').leaf).toBe(false);
  });

  test('the topic is the one stored on the top task, for the whole tree', () => {
    const topic = { ferret: 'lead', id: 'A7' };
    const tasks = [make('F1', { topic }), make('F2', {}, { parent: { id: 'F1' } })];
    expect(cardOf(tasks, 'F1').topic).toBe('lead/A7');
    expect(cardOf(tasks, 'F2').topic).toBe('lead/A7');
    expect(cardOf([make('F3')], 'F3').topic).toBeUndefined();
  });
});

describe('what runs now', () => {
  test('a task at work whose assignee is a live ferret is running, a helper when it is a leaf', () => {
    const tasks = [make('F1', {}, { assignee: 'ferret-1' })];
    const result = input(tasks, { live: new Set(['ferret-1']) });
    expect(result.cards[0]!.state).toBe('running');
    expect(result.running).toEqual([{ card: 'F1', as: 'helper', ferrets: 1, ferret: 'ferret-1' }]);
  });

  test('a parent that is running is a lead', () => {
    const tasks = [make('F1', {}, { assignee: 'lead-1' }), make('F2', {}, { parent: { id: 'F1' } })];
    expect(input(tasks, { live: new Set(['lead-1']) }).running).toEqual([
      { card: 'F1', as: 'lead', ferrets: 1, ferret: 'lead-1' },
    ]);
  });

  test('a stopped ferret, or none, holds nothing', () => {
    expect(input([make('F1', {}, { assignee: 'gone' })], { live: new Set(['other']) }).running).toEqual([]);
    expect(input([make('F1')], { live: new Set(['ferret-1']) }).running).toEqual([]);
  });

  test.each(['failed', 'superseded'] as const)(
    'a task that ended as %s while its ferret is still live keeps holding that ferret’s slot',
    stage => {
      const tasks = [make('F1', { stage }, { assignee: 'ferret-1' })];
      const result = input(tasks, { live: new Set(['ferret-1']) });
      expect(result.cards[0]!.state).toBe(stage);
      expect(result.running).toEqual([{ card: 'F1', as: 'helper', ferrets: 1, ferret: 'ferret-1' }]);
      expect(input(tasks, { live: new Set() }).running).toEqual([]);
    },
  );

  test('a dropped task whose ferret is still live keeps holding its slot', () => {
    const tasks = [make('F1', {}, { assignee: 'ferret-1', dropped: { reason: 'no', at: NOW } as never })];
    const result = input(tasks, { live: new Set(['ferret-1']) });
    expect(result.cards[0]!.state).toBe('dropped');
    expect(result.running).toEqual([{ card: 'F1', as: 'helper', ferrets: 1, ferret: 'ferret-1' }]);
  });

  test.each(['triage', 'discovery', 'spec', 'plans', 'built', 'proven', 'parked', 'done'] as const)(
    'a live ferret on a task at %s holds a slot too: the slot follows the ferret, never the stage',
    stage => {
      const tasks = [make('F1', { stage }, { assignee: 'ferret-1' })];
      expect(input(tasks, { live: new Set(['ferret-1']) }).running).toEqual([
        { card: 'F1', as: 'helper', ferrets: 1, ferret: 'ferret-1' },
      ]);
      expect(input(tasks, { live: new Set() }).running).toEqual([]);
    },
  );

  test('a stalled task whose ferret is live is running and holds a slot, and one with no live ferret still waits', () => {
    const tasks = [make('F1', { stage: 'stalled', resumeTo: 'work' }, { assignee: 'ferret-1' })];
    const live = input(tasks, { live: new Set(['ferret-1']) });
    expect(live.cards[0]!.state).toBe('running');
    expect(live.running).toEqual([{ card: 'F1', as: 'helper', ferrets: 1, ferret: 'ferret-1' }]);
    const gone = input(tasks, { live: new Set() });
    expect(gone.cards[0]!.state).toBe('stalled');
    expect(gone.running).toEqual([]);
  });

  test('the weight is the live round ferrets of the task, at least one', () => {
    const tasks = [
      make('F1', {}, { assignee: 'a' }),
      make('F2', {}, { assignee: 'b' }),
      make('F3', {}, { assignee: 'c' }),
    ];
    const roles = new Map([
      ['F1', 3],
      ['F2', 0],
    ]);
    const result = input(tasks, { live: new Set(['a', 'b', 'c']), roles });
    expect(result.running.map(entry => [entry.card, entry.ferrets])).toEqual([
      ['F1', 3],
      ['F2', 1],
      ['F3', 1],
    ]);
  });
});

describe('blocks', () => {
  test('a dependency on an unfinished task is open; one the target freed is not', () => {
    const target = make('F1');
    const built = make('F1', { stage: 'built', milestones: { builtAt: NOW } });
    const waiter = make('F2', {}, { dependsOn: [{ task: { id: 'F1' }, until: 'shipped' }] });
    expect(cardOf([target, waiter], 'F2').blocks).toEqual([
      { kind: 'build-after', on: 'F1', freedBy: 'built', open: true },
    ]);
    expect(cardOf([built, waiter], 'F2').blocks).toEqual([
      { kind: 'build-after', on: 'F1', freedBy: 'built', open: false },
    ]);
  });

  test('a dependency on a task that is gone still holds (dangling is never open)', () => {
    const waiter = make('F2', {}, { dependsOn: [{ task: { id: 'F404' }, until: 'shipped' }] });
    expect(cardOf([waiter], 'F2').blocks[0]).toMatchObject({ on: 'F404', open: true });
  });

  test('a dependency on another machine holds, and can never be a local task’s id', () => {
    const waiter = make('F2', {}, { dependsOn: [{ task: { id: 'F1', machineId: 'elsewhere' }, until: 'shipped' }] });
    expect(cardOf([waiter], 'F2').blocks[0]).toMatchObject({ on: 'elsewhere:F1', open: true });
  });

  test('a block on the world is open until a person frees it', () => {
    const world = make(
      'F1',
      {},
      {
        worldBlocks: [
          { kind: 'legal-review', on: null, freedBy: 'by-hand', since: NOW, note: 'legal' },
          { kind: 'access', on: null, freedBy: 'access-granted', since: NOW, note: 'login', freedAt: NOW },
        ],
      },
    );
    expect(cardOf([world], 'F1').blocks).toEqual([{ kind: 'legal-review', on: null, freedBy: 'by-hand', open: true }]);
  });

  test('a decision waits on its ask, so one question that gates several tasks is one decision', () => {
    const decision = { kind: 'decision', on: null, freedBy: 'owner-decision', since: NOW, note: 'which?' } as const;
    const a = make('F1', {}, { worldBlocks: [decision] });
    const b = make('F2', {}, { worldBlocks: [decision] });
    const asks = new Map([['F1', 'lead/A4']]);
    expect(cardOf([a, b], 'F1', { asks }).blocks[0]).toMatchObject({ on: 'ask:lead/A4' });
    expect(cardOf([a, b], 'F2', { asks }).blocks[0]).toMatchObject({ on: null });
  });

  test('only a decision or an approval takes an ask; other blocks on the world stay on nothing', () => {
    const other = make(
      'F1',
      {},
      {
        worldBlocks: [{ kind: 'someone-else', on: null, freedBy: 'outside-reply', since: NOW, note: 'vendor' }],
      },
    );
    expect(cardOf([other], 'F1', { asks: new Map([['F1', 'lead/A4']]) }).blocks[0]).toMatchObject({ on: null });
  });
});

describe('capacity and spend, from the settings', () => {
  const work = (value: unknown) => WorkConfigSchema.parse(value);

  test('every project gets a capacity: its own, else the default', () => {
    const tasks = [make('F1'), make('F2', {}, { projectId: OTHER_PROJECT })];
    const result = input(tasks, { work: work({ capacity: { projects: { [OTHER_PROJECT]: { maxRunning: 2 } } } }) });
    expect(result.projects).toEqual({ [PROJECT]: { maxRunning: 6 }, [OTHER_PROJECT]: { maxRunning: 2 } });
    expect(result.machine).toEqual({ maxRunning: 12 });
  });

  test('with no limit set, no limit, no spent figure and no cost are passed: nothing can stall for money', () => {
    const result = input([make('F1')], {
      spent: { machineMicros: 99_000_000, byProjectMicros: new Map([[PROJECT, 99_000_000]]) },
    });
    expect(result.projects[PROJECT]).toEqual({ maxRunning: 6 });
    expect(result.machine).toEqual({ maxRunning: 12 });
    expect(result.cards[0]!.costMicros).toBeUndefined();
  });

  test('a project limit passes that project’s limit and spend, and the minimum cost for its tasks only', () => {
    const tasks = [make('F1'), make('F2', {}, { projectId: OTHER_PROJECT })];
    const result = input(tasks, {
      work: work({ capacity: { projects: { [PROJECT]: { usdPerDay: 5 } } }, minCostUsd: 0.75 }),
      spent: { machineMicros: undefined, byProjectMicros: new Map([[PROJECT, 3_500_000]]) },
    });
    expect(result.projects[PROJECT]).toEqual({
      maxRunning: 6,
      usdPerDayMicros: 5_000_000,
      spentMicrosToday: 3_500_000,
    });
    expect(result.projects[OTHER_PROJECT]).toEqual({ maxRunning: 6 });
    expect(result.cards.map(card => card.costMicros)).toEqual([750_000, undefined]);
  });

  test('a limit whose spend was not read counts as nothing spent', () => {
    const result = input([make('F1')], { work: work({ capacity: { projects: { [PROJECT]: { usdPerDay: 5 } } } }) });
    expect(result.projects[PROJECT]).toEqual({ maxRunning: 6, usdPerDayMicros: 5_000_000, spentMicrosToday: 0 });
  });

  test('a machine limit passes the machine’s limit and spend, and the minimum cost for every task', () => {
    const result = input([make('F1')], {
      work: work({ capacity: { machine: { usdPerDay: 40 } } }),
      spent: { machineMicros: 12_000_000, byProjectMicros: new Map() },
    });
    expect(result.machine).toEqual({ maxRunning: 12, usdPerDayMicros: 40_000_000, spentMicrosToday: 12_000_000 });
    expect(result.cards[0]!.costMicros).toBe(500_000);
    const unread = input([make('F1')], { work: work({ capacity: { machine: { usdPerDay: 40 } } }) });
    expect(unread.machine.spentMicrosToday).toBe(0);
  });
});

describe('what cannot be scheduled is said', () => {
  test('two tasks with one id are refused, with the reason', () => {
    const result = toScheduleInput([make('F1'), make('F1')], facts([make('F1')]));
    expect(result).toEqual({ ok: false, error: 'duplicate task id F1' });
  });
});
