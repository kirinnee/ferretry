import { describe, expect, test } from 'bun:test';
import {
  MAX_USD_FIGURE,
  type Task,
  type WorkBlock,
  type WorkConfig,
  WorkConfigSchema,
} from '../../../contract/index.ts';
import { BoardIndex } from '../../../daemon/lib/board/index.ts';
import { occupancyOf } from '../../../daemon/lib/work/occupancy.ts';
import {
  closedProjects,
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

/** What a test says about who is alive: the live ferrets, and the round ferrets each task runs (distinct ferrets, in the task's project). */
interface Alive {
  readonly live?: ReadonlySet<string>;
  readonly roles?: ReadonlyMap<string, number>;
}
const rounds = (roles: ReadonlyMap<string, number>) =>
  [...roles].flatMap(([task, count]) =>
    Array.from({ length: count }, (_, each) => ({ task, ferret: `${task}-r${each}`, project: PROJECT })),
  );

const facts = (tasks: readonly Task[], over: Partial<PlanFacts> & Alive = {}): PlanFacts => {
  const { live = new Set<string>(), roles = new Map<string, number>(), ...rest } = over;
  const everyone = new Set([...live, ...rounds(roles).map(row => row.ferret)]);
  return {
    index: new BoardIndex(tasks, MACHINE),
    laneSets: new Map([[PROJECT, lanes(PROJECT)]]),
    holdings: occupancyOf(tasks, rounds(roles), everyone),
    asks: new Map(),
    work: WorkConfigSchema.parse({}),
    spent: { machineMicros: undefined, byProjectMicros: new Map() },
    ...rest,
  };
};

const input = (tasks: readonly Task[], over: Partial<PlanFacts> & Alive = {}) => {
  const result = toScheduleInput(tasks, facts(tasks, over));
  if (!result.ok) throw new Error(result.error);
  return result.value;
};
const cardOf = (tasks: readonly Task[], name: string, over: Partial<PlanFacts> & Alive = {}) =>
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
    // every end in UNBUILT_ENDS is finished: an emergency flag on a failed ancestor lifts nothing
    expect(cardOf([make('F1', { emergency: true, stage: 'failed' })], 'F1').emergency).toBe(false);
    expect(cardOf([make('F1', { emergency: true, stage: 'dropped' })], 'F1').emergency).toBe(false);
  });

  test('carries priority, creation time, project and the deadline (Part D owns what an overdue row plans)', () => {
    const card = cardOf(
      [make('F1', { priority: 'high', deadline: '2026-11-01T00:00:00.000Z' }, { projectId: OTHER_PROJECT })],
      'F1',
    );
    expect(card).toMatchObject({ priority: 'high', deadline: '2026-11-01T00:00:00.000Z', project: OTHER_PROJECT });
    expect(String(card.createdAt)).toBe(NOW);
    expect(cardOf([make('F2')], 'F2').priority).toBeNull();
    expect(cardOf([make('F2')], 'F2').deadline).toBeNull();
  });

  test('a deadline that is no instant reaches the scheduler as none: it fails nothing and never refuses the plan', () => {
    expect(cardOf([make('F1', { deadline: 'soon' as never })], 'F1').deadline).toBeNull();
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
    expect(result.running).toEqual([{ card: 'F1', as: 'helper', ferret: 'ferret-1' }]);
  });

  test('a parent that is running is a lead', () => {
    const tasks = [make('F1', {}, { assignee: 'lead-1' }), make('F2', {}, { parent: { id: 'F1' } })];
    expect(input(tasks, { live: new Set(['lead-1']) }).running).toEqual([{ card: 'F1', as: 'lead', ferret: 'lead-1' }]);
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
      expect(result.running).toEqual([{ card: 'F1', as: 'helper', ferret: 'ferret-1' }]);
      expect(input(tasks, { live: new Set() }).running).toEqual([]);
    },
  );

  test('a dropped task whose ferret is still live keeps holding its slot', () => {
    const tasks = [make('F1', {}, { assignee: 'ferret-1', dropped: { reason: 'no', at: NOW } as never })];
    const result = input(tasks, { live: new Set(['ferret-1']) });
    expect(result.cards[0]!.state).toBe('dropped');
    expect(result.running).toEqual([{ card: 'F1', as: 'helper', ferret: 'ferret-1' }]);
  });

  test.each(['triage', 'discovery', 'spec', 'plans', 'built', 'proven', 'parked', 'done'] as const)(
    'a live ferret on a task at %s holds a slot too: the slot follows the ferret, never the stage',
    stage => {
      const tasks = [make('F1', { stage }, { assignee: 'ferret-1' })];
      expect(input(tasks, { live: new Set(['ferret-1']) }).running).toEqual([
        { card: 'F1', as: 'helper', ferret: 'ferret-1' },
      ]);
      expect(input(tasks, { live: new Set() }).running).toEqual([]);
    },
  );

  test('a stalled task whose ferret is live is running and holds a slot, and one with no live ferret still waits', () => {
    const tasks = [make('F1', { stage: 'stalled', resumeTo: 'work' }, { assignee: 'ferret-1' })];
    const live = input(tasks, { live: new Set(['ferret-1']) });
    expect(live.cards[0]!.state).toBe('running');
    expect(live.running).toEqual([{ card: 'F1', as: 'helper', ferret: 'ferret-1' }]);
    const gone = input(tasks, { live: new Set() });
    expect(gone.cards[0]!.state).toBe('stalled');
    expect(gone.running).toEqual([]);
  });

  test('a task with a round is held by each of its round ferrets, one entry each', () => {
    const tasks = [
      make('F1', {}, { assignee: 'a' }),
      make('F2', {}, { assignee: 'b' }),
      make('F3', {}, { assignee: 'c' }),
    ];
    const result = input(tasks, { live: new Set(['a', 'b', 'c']), roles: new Map([['F1', 3]]) });
    expect(result.running.map(entry => [entry.card, entry.ferret])).toEqual([
      ['F1', 'F1-r0'],
      ['F1', 'F1-r1'],
      ['F1', 'F1-r2'],
      ['F1', 'a'],
      ['F2', 'b'],
      ['F3', 'c'],
    ]);
  });
});

describe('live round ferrets', () => {
  const entries = (tasks: readonly Task[], live: string[], roles: [string, number][]) =>
    input(tasks, { live: new Set(live), roles: new Map(roles) }).running.map(
      ({ card, as, ferret }) => `${card} ${as} ${ferret}`,
    );

  test('a task in a round is running whoever its assignee is, and each round ferret is its own holder', () => {
    const tasks = [make('F1', {}, { assignee: 'gone' }), make('F2')];
    const result = input(tasks, { roles: new Map([['F1', 3]]) });
    expect(result.cards.map(card => [card.id, card.state])).toEqual([
      ['F1', 'running'],
      ['F2', 'ready'],
    ]);
    expect(entries(tasks, [], [['F1', 3]])).toEqual(['F1 helper F1-r0', 'F1 helper F1-r1', 'F1 helper F1-r2']);
  });

  test('a PARENT in a round holds its round ferrets as helpers (workers), never as a lead that lends its slot', () => {
    const tasks = [make('F1'), make('F2', { stage: 'spec' }, { parent: { id: 'F1' } })];
    expect(entries(tasks, [], [['F1', 3]])).toEqual(['F1 helper F1-r0', 'F1 helper F1-r1', 'F1 helper F1-r2']);
  });

  test('a parent that a live lead holds beside its rounds keeps the lead a lead', () => {
    const tasks = [make('F1', {}, { assignee: 'lead' }), make('F2', {}, { parent: { id: 'F1' } })];
    expect(entries(tasks, ['lead'], [['F1', 1]])).toEqual(['F1 helper F1-r0', 'F1 lead lead']);
  });

  test('a ferret that is both the assignee and a round ferret of one task is one holder, the worker', () => {
    const tasks = [make('F1', {}, { assignee: 'F1-r0' })];
    expect(entries(tasks, ['F1-r0'], [['F1', 1]])).toEqual(['F1 helper F1-r0']);
  });

  test('two rounds under one assignee are distinct ferrets beside it', () => {
    const tasks = [make('F1', {}, { assignee: 'a' }), make('F2', {}, { assignee: 'a' })];
    expect(
      entries(
        tasks,
        ['a'],
        [
          ['F1', 1],
          ['F2', 1],
        ],
      ),
    ).toEqual(['F1 helper F1-r0', 'F1 helper a', 'F2 helper F2-r0', 'F2 helper a']);
  });

  test('a task with no round still names its live assignee, one ferret', () => {
    expect(entries([make('F1', {}, { assignee: 'a' })], ['a'], [])).toEqual(['F1 helper a']);
  });

  test('a holder whose task the board does not show in that project stands in as a failed card there, and holds its slot', () => {
    const tasks = [make('F2')];
    const held = [{ ferret: 'r1', task: 'F1', project: OTHER_PROJECT, round: true }];
    const result = input(tasks, { holdings: held });
    expect(result.cards.find(card => card.id === 'held:F1@' + OTHER_PROJECT)).toMatchObject({
      project: OTHER_PROJECT,
      state: 'failed',
      leaf: true,
      emergency: false,
    });
    expect(result.running).toEqual([{ card: 'held:F1@' + OTHER_PROJECT, as: 'helper', ferret: 'r1' }]);
    expect(result.projects[OTHER_PROJECT]?.maxRunning).toBeGreaterThan(0);
    // one stand-in per task and project, however many ferrets
    const two = [...held, { ferret: 'r2', task: 'F1', project: OTHER_PROJECT, round: true }];
    expect(input(tasks, { holdings: two }).cards.filter(card => card.id.startsWith('held:'))).toHaveLength(1);
  });

  test("a holder in a project other than its task card's is placed in the project it works in", () => {
    const tasks = [make('F1')];
    const result = input(tasks, { holdings: [{ ferret: 'r1', task: 'F1', project: OTHER_PROJECT, round: true }] });
    expect(result.cards.find(card => card.id === 'F1')?.state).toBe('ready');
    expect(result.running).toEqual([{ card: 'held:F1@' + OTHER_PROJECT, as: 'helper', ferret: 'r1' }]);
  });

  test('a task kept stalled is read as parked and lifts no emergency: it is as if it were not there', () => {
    const kept = make('F1', { stage: 'stalled', resumeTo: 'work', emergency: true });
    const result = input([kept], { keep: new Set(['F1']) });
    expect(result.cards[0]).toMatchObject({ state: 'parked', emergency: false });
    expect(input([kept]).cards[0]).toMatchObject({ state: 'stalled', emergency: true });
  });
});

describe('what an active run holds (one rule, keyed by the run)', () => {
  test('a run is reserved by its task, whoever holds it: its weight less the ferrets of it that are live; no figure, no run', () => {
    const tasks = [make('F1'), make('F2'), make('F3'), make('F4')];
    const startFerrets = new Map([
      ['F1', 4],
      ['F2', 1],
      ['F3', 3],
    ]);
    const result = input(tasks, { startFerrets, live: new Set(['h-1', 'h-3']), roles: new Map([['F3', 1]]) });
    // F1 and F2 have no live holder here (the assignee is not in the roster), F3 has one round role live
    expect(result.rounds).toEqual([
      { card: 'F1', pending: 4 },
      { card: 'F2', pending: 1 },
      { card: 'F3', pending: 2 },
    ]);
    expect(result.cards.every(card => !('ferrets' in card))).toBe(true);
    expect(input(tasks).rounds).toEqual([]);
  });

  test('a make or watch task nobody holds waits when a dispatcher acts on the plan; a plain reading keeps it assignable', () => {
    const tasks = [make('F1', { kind: 'make' }), make('F2', { kind: 'watch' }), make('F3', { kind: 'find-out' })];
    const acting = input(tasks, { dispatching: true });
    const waits = (name: string) => acting.cards.find(card => card.id === name)?.waits;
    expect(waits('F1')).toContain('lead’s own');
    expect(waits('F2')).toContain('lead’s own');
    expect(waits('F3')).toBeUndefined();
    expect(acting.preemption).toBe(false);
    const reading = input(tasks);
    expect(reading.cards.some(card => card.waits !== undefined)).toBe(false);
    expect(reading.preemption).toBeUndefined();
  });

  test('a held make task does not wait, whoever holds it', () => {
    const held = input([make('F1', { kind: 'make' }, { assignee: 'h-1' })], {
      dispatching: true,
      live: new Set(['h-1']),
    });
    expect(held.cards[0]?.waits).toBeUndefined();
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

  // Usage prices a session only once it has stopped, so what a RUNNING ferret spent today is in nobody's figure (E6 must add it).
  describe('the ferrets running now are held at the minimum cost against a limit', () => {
    const running = [make('F1', {}, { assignee: 'a' }), make('F2', {}, { assignee: 'b' }), make('F3')];
    const alive = { live: new Set(['a', 'b']) };

    test('each distinct live ferret of the scope adds the minimum cost to what was spent, in the project and on the machine', () => {
      const result = input(running, {
        ...alive,
        dispatching: true,
        work: work({
          capacity: { machine: { usdPerDay: 40 }, projects: { [PROJECT]: { usdPerDay: 5 } } },
          minCostUsd: 0.75,
        }),
        spent: { machineMicros: 12_000_000, byProjectMicros: new Map([[PROJECT, 2_000_000]]) },
      });
      expect(result.projects[PROJECT]?.spentMicrosToday).toBe(2_000_000 + 2 * 750_000);
      expect(result.machine.spentMicrosToday).toBe(12_000_000 + 2 * 750_000);
    });

    test('with dispatch off the figures are the recorded spend alone, as before dispatch existed', () => {
      const result = input(running, {
        ...alive,
        work: work({
          capacity: { machine: { usdPerDay: 40 }, projects: { [PROJECT]: { usdPerDay: 5 } } },
          minCostUsd: 0.75,
        }),
        spent: { machineMicros: 12_000_000, byProjectMicros: new Map([[PROJECT, 2_000_000]]) },
      });
      expect(result.projects[PROJECT]?.spentMicrosToday).toBe(2_000_000);
      expect(result.machine.spentMicrosToday).toBe(12_000_000);
    });

    test('a ferret on two tasks is one ferret, and a ferret of another project is not held against this one', () => {
      const other = { ...make('F9', {}, { assignee: 'c' }), projectId: OTHER_PROJECT };
      const result = input([make('F1', {}, { assignee: 'a' }), make('F2', {}, { assignee: 'a' }), other], {
        live: new Set(['a', 'c']),
        dispatching: true,
        laneSets: new Map([
          [PROJECT, lanes(PROJECT)],
          [OTHER_PROJECT, lanes(OTHER_PROJECT)],
        ]),
        work: work({
          capacity: { machine: { usdPerDay: 40 }, projects: { [PROJECT]: { usdPerDay: 5 } } },
          minCostUsd: 1,
        }),
      });
      expect(result.projects[PROJECT]?.spentMicrosToday).toBe(1_000_000);
      expect(result.machine.spentMicrosToday).toBe(2_000_000);
    });

    test('with no limit nothing is held, and the held sum never passes the bound a money figure keeps', () => {
      expect(input(running, { ...alive, dispatching: true }).machine).toEqual({ maxRunning: 12 });
      const huge = input(running, {
        ...alive,
        dispatching: true,
        work: work({ capacity: { machine: { usdPerDay: 40 } }, minCostUsd: MAX_USD_FIGURE }),
      });
      expect(huge.machine.spentMicrosToday).toBe(MAX_USD_FIGURE * 1_000_000);
    });
  });
});

describe('what cannot be scheduled is said', () => {
  test('two tasks with one id are refused, with the reason', () => {
    const result = toScheduleInput([make('F1'), make('F1')], facts([make('F1')]));
    expect(result).toEqual({ ok: false, error: 'duplicate task id F1' });
  });
});

describe('a project the scheduler is told to leave alone, and the others plan on', () => {
  const tooBig = 10_000_000_000;
  const loose = (capacity: unknown, minCostUsd = 0.5): WorkConfig =>
    ({
      capacity: {
        machine: { maxRunning: 12 },
        defaultProject: { maxRunning: 6 },
        projects: {},
        ...(capacity as object),
      },
      minCostUsd,
    }) as WorkConfig;
  const pair = [make('F1', { deadline: NOW }), make('F2', { deadline: NOW }, { projectId: OTHER_PROJECT })];
  const closedOf = (over: Partial<PlanFacts>) => closedProjects(pair, facts(pair, over));

  test('a project limit past the contract bound closes THAT project only: no room, yet each deadline still reaches the plan', () => {
    const work = loose({ projects: { [PROJECT]: { maxRunning: 3, usdPerDay: tooBig } } });
    expect([...closedOf({ work })]).toEqual([[PROJECT, 'its spend limit is not a figure the scheduler can hold']]);
    const result = input(pair, { work });
    expect(result.projects).toEqual({ [PROJECT]: { maxRunning: 0 }, [OTHER_PROJECT]: { maxRunning: 6 } });
    expect(result.cards.map(card => String(card.deadline))).toEqual([NOW, NOW]);
    expect(result.cards.map(card => card.costMicros)).toEqual([undefined, undefined]);
  });

  test('the largest figure the contract accepts is one the scheduler holds: nothing is closed', () => {
    const work = WorkConfigSchema.parse({
      capacity: { machine: { usdPerDay: MAX_USD_FIGURE }, projects: { [PROJECT]: { usdPerDay: MAX_USD_FIGURE } } },
      minCostUsd: MAX_USD_FIGURE,
    });
    expect(closedOf({ work }).size).toBe(0);
    const result = input(pair, { work });
    expect(result.projects[PROJECT]?.usdPerDayMicros).toBe(1_000_000_000_000_000);
    expect(result.machine.usdPerDayMicros).toBe(1_000_000_000_000_000);
  });

  test('a spend figure from the ledger that is no whole number of micros closes that project: a fraction, a negative, a huge one', () => {
    for (const bad of [1.5, -1, Number.NaN, 2 ** 60]) {
      const work = WorkConfigSchema.parse({ capacity: { projects: { [PROJECT]: { usdPerDay: 5 } } } });
      const spent = { machineMicros: undefined, byProjectMicros: new Map([[PROJECT, bad]]) };
      expect([...closedOf({ work, spent }).keys()]).toEqual([PROJECT]);
      expect(closedOf({ work, spent }).get(PROJECT)).toBe(
        'what was spent today in it is not a figure the scheduler can hold',
      );
      expect(input(pair, { work, spent }).projects[OTHER_PROJECT]).toEqual({ maxRunning: 6 });
    }
  });

  test('a machine figure that cannot be held leaves EVERY project alone and passes no machine limit', () => {
    const spent = { machineMicros: 1.5, byProjectMicros: new Map() };
    const work = WorkConfigSchema.parse({ capacity: { machine: { usdPerDay: 40 } } });
    expect([...closedOf({ work, spent })]).toEqual([
      [PROJECT, 'what was spent today on the machine is not a figure the scheduler can hold'],
      [OTHER_PROJECT, 'what was spent today on the machine is not a figure the scheduler can hold'],
    ]);
    expect(input(pair, { work, spent }).machine).toEqual({ maxRunning: 12 });
    expect([...closedOf({ work: loose({ machine: { maxRunning: 12, usdPerDay: tooBig } }) }).values()]).toEqual([
      'the machine spend limit is not a figure the scheduler can hold',
      'the machine spend limit is not a figure the scheduler can hold',
    ]);
    expect(closedOf({ work: loose({}, tooBig) }).size).toBe(2);
  });

  test('a project whose lanes could not be read is left alone, and a dependency on one of its tasks waits', () => {
    const target = make('F3', { stage: 'done' }, { projectId: OTHER_PROJECT });
    const waiting = make('F4', {}, { dependsOn: [{ task: { id: 'F3' }, until: 'done-after' }] as never });
    const tasks = [pair[0]!, target, waiting];
    const read = (unreadable: ReadonlyMap<string, string> | undefined) =>
      input(tasks, {
        laneSets: new Map([[PROJECT, lanes(PROJECT)]]),
        ...(unreadable === undefined ? {} : { unreadable }),
      });
    // readable: the dependency is done, so it is freed
    expect(
      read(undefined)
        .cards.find(card => card.id === 'F4')!
        .blocks.map(block => block.open),
    ).toEqual([false]);
    const damaged = new Map([[OTHER_PROJECT, 'the board lanes are damaged']]);
    expect(closedProjects(tasks, facts(tasks, { unreadable: damaged })).get(OTHER_PROJECT)).toBe(
      'its lanes could not be read (the board lanes are damaged)',
    );
    const result = read(damaged);
    expect(result.cards.find(card => card.id === 'F4')!.blocks.map(block => block.open)).toEqual([true]);
    expect(result.cards.find(card => card.id === 'F3')!.deadline).toBeNull();
    expect(result.projects[PROJECT]).toEqual({ maxRunning: 6 });
  });

  test('a dependency on a task of a project closed for MONEY waits too, a Work target or a legacy one (GPT #4)', () => {
    const waiting = make('F4', {}, { dependsOn: [{ task: { id: 'F3' }, until: 'done-after' }] as never });
    const work = WorkConfigSchema.parse({ capacity: { projects: { [OTHER_PROJECT]: { usdPerDay: 5 } } } });
    const spent = { machineMicros: undefined, byProjectMicros: new Map([[OTHER_PROJECT, 1_000_000_000_000_001]]) };
    const target = make('F3', { stage: 'done' }, { projectId: OTHER_PROJECT });
    const laneSets = new Map([
      [PROJECT, lanes(PROJECT)],
      [OTHER_PROJECT, lanes(OTHER_PROJECT)],
    ]);
    const opens = (tasks: readonly Task[], over: Partial<PlanFacts>) =>
      cardOf(tasks, 'F4', { laneSets, ...over }).blocks.map(block => block.open);
    // the money is fine: the done target frees the dependency
    expect(opens([waiting, target], { work })).toEqual([false]);
    expect(closedProjects([waiting, target], facts([waiting, target], { work, spent })).has(OTHER_PROJECT)).toBe(true);
    expect(opens([waiting, target], { work, spent })).toEqual([true]);
    // a legacy target (no Work block) in a project with no Work task is lane-only: it waits when its lanes cannot be read
    const legacy = { ...target, work: undefined, laneId: 'closed' } as unknown as Task;
    expect(opens([waiting, legacy], {})).toEqual([false]);
    expect(opens([waiting, legacy], { unreadable: new Map([[OTHER_PROJECT, 'damaged']]) })).toEqual([true]);
  });

  test('the running tasks of a project left alone keep their place in the occupancy and are named not preemptible (GPT #2)', () => {
    const held = make('F5', {}, { projectId: OTHER_PROJECT, assignee: 'a' });
    const open = make('F6', {});
    const tasks = [held, open];
    const work = WorkConfigSchema.parse({ capacity: { projects: { [OTHER_PROJECT]: { usdPerDay: 5 } } } });
    const spent = { machineMicros: undefined, byProjectMicros: new Map([[OTHER_PROJECT, 1.5]]) };
    const result = input(tasks, { work, spent, live: new Set(['a']) });
    expect(result.running).toEqual([{ card: 'F5', as: 'helper', ferret: 'a' }]);
    expect(result.notPreemptible).toEqual(['F5']);
    expect(result.projects[OTHER_PROJECT]).toEqual({ maxRunning: 0 });
    // nothing is closed: nothing is named
    expect(input(tasks, { live: new Set(['a']) }).notPreemptible).toEqual([]);
  });
});
