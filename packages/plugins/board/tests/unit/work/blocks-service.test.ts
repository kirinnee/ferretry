import { describe, expect, test } from 'bun:test';
import type { BoardDependency, Task } from '../../../contract/index.ts';
import {
  BoardIndex,
  applyAction,
  blockedBy,
  danglingBy,
  dependencyStatus,
  deriveView,
  targetEvents,
  type TaskContext,
} from '../../../daemon/lib/board/index.ts';
import {
  blockCycle,
  cycleCheck,
  freeDependency,
  freeWorldBlock,
  putWorldBlock,
} from '../../../daemon/lib/work/blocks-service.ts';
import { effectiveBlocks } from '../../../daemon/lib/work/holds.ts';
import { boardTask, lanes, MACHINE, NOW, PROJECT } from '../board/support.ts';
import { workTask } from '../../support/work.ts';

const sets = new Map([[PROJECT, lanes(PROJECT)]]);
const index = (...tasks: Task[]): BoardIndex => new BoardIndex(tasks, MACHINE);
const dep = (id: string, until: string, over: Partial<BoardDependency> = {}): BoardDependency => ({
  task: { id },
  until,
  ...over,
});
const waiter = (...dependsOn: BoardDependency[]): Task => boardTask({ id: 'F1', dependsOn });
const approved = { via: 'owner', at: NOW, by: 'owner' } as const;

describe('what happened to a task others wait for', () => {
  test('a Work task is approved by its spec, built by its milestone, proven and done by its stage', () => {
    const spec = { version: 1, bytes: 0, approved };
    expect(targetEvents(workTask({ stage: 'spec', spec }), sets, false).approved).toBe(true);
    expect(targetEvents(workTask({ stage: 'spec' }), sets, false).approved).toBe(false);
    expect(targetEvents(workTask({ stage: 'built', milestones: { builtAt: NOW } }), sets, false).built).toBe(true);
    expect(targetEvents(workTask({ stage: 'work' }), sets, false).built).toBe(false);
    expect(targetEvents(workTask({ stage: 'proven' }), sets, false).proven).toBe(true);
    expect(targetEvents(workTask({ stage: 'built', milestones: { builtAt: NOW } }), sets, false).proven).toBe(false);
    expect(targetEvents(workTask({ stage: 'done' }), sets, false).done).toBe(true);
    expect(targetEvents(workTask({ stage: 'work' }), sets, false).done).toBe(false);
  });

  // 3487 round 3: a make task's build is read from its stage as well as its milestone, so the two never disagree.
  test.each([
    ['built', { stage: 'built' }, { approved: true, built: true, proven: false, done: false }],
    ['proven', { stage: 'proven' }, { approved: true, built: true, proven: true, done: false }],
    ['done', { stage: 'done' }, { approved: true, built: true, proven: false, done: true }],
    ['work', { stage: 'work' }, { approved: true, built: false, proven: false, done: false }],
    ['spec', { stage: 'spec' }, { approved: false, built: false, proven: false, done: false }],
    ['done, built by milestone', { stage: 'done', milestones: { builtAt: NOW } }, { built: true, done: true }],
    ['parked after a build', { stage: 'parked', milestones: { builtAt: NOW } }, { built: true, done: false }],
    // 3487 round 4: a parked or stalled task is where it returns to (resumeTo), so its place proves a build or an approval
    ['parked after built', { stage: 'parked', resumeTo: 'built' }, { approved: true, built: true, proven: false }],
    ['parked after proven', { stage: 'parked', resumeTo: 'proven' }, { approved: true, built: true, proven: true }],
    ['parked after work', { stage: 'parked', resumeTo: 'work' }, { approved: true, built: false, proven: false }],
    ['parked after spec', { stage: 'parked', resumeTo: 'spec' }, { approved: false, built: false, proven: false }],
    ['stalled after plans', { stage: 'stalled', resumeTo: 'plans' }, { approved: true, built: false }],
    ['stalled after work', { stage: 'stalled', resumeTo: 'work' }, { approved: true, built: false }],
    ['stalled after built', { stage: 'stalled', resumeTo: 'built' }, { approved: true, built: true }],
    ['stalled after triage', { stage: 'stalled', resumeTo: 'triage' }, { approved: false, built: false }],
    ['parked with nowhere to return', { stage: 'parked' }, { approved: false, built: false, proven: false }],
    ['failed, never built', { stage: 'failed' }, { approved: false, built: false, proven: false, done: false }],
    ['failed after a build', { stage: 'failed', milestones: { builtAt: NOW } }, { built: false, done: false }],
    ['an act at done', { kind: 'act', stage: 'done' }, { built: false, proven: false, done: true }],
    ['a find-out at built', { kind: 'find-out', stage: 'built' }, { built: false, proven: false, done: false }],
  ] as const)('a make task at %s with no other record reads %j', (_name, work, expected) => {
    expect(targetEvents(workTask(work as never), sets, false)).toMatchObject(expected);
  });

  test.each([
    ['built', { stage: 'built' }],
    ['proven', { stage: 'proven' }],
    ['done', { stage: 'done' }],
  ] as const)('released follows a build read from the %s stage, and needs a linked release', (_name, work) => {
    const task = workTask(work as never);
    expect(targetEvents(task, sets, false).released).toBe(false);
    expect(targetEvents(task, sets, true).released).toBe(true);
    expect(targetEvents(workTask({ stage: 'work' }), sets, true).released).toBe(false);
  });

  test('released needs a recorded build AND a release; nothing else about the lane says so', () => {
    const built = workTask({ stage: 'built', milestones: { builtAt: NOW } });
    expect(targetEvents(built, sets, false).released).toBe(false);
    expect(targetEvents(built, sets, true).released).toBe(true);
  });

  test('merged is a linked PR that merged', () => {
    const pr = { ...boardTask().links, prs: [mergedPr()] };
    expect(targetEvents(boardTask({ links: pr }), sets, false).merged).toBe(true);
    expect(targetEvents(boardTask(), sets, false).merged).toBe(false);
  });

  test('a task from before Work reads from the category of its lane', () => {
    expect(targetEvents(boardTask({ laneId: 'todo' }), sets, false)).toEqual({
      approved: false,
      built: false,
      proven: false,
      done: false,
      released: false,
      merged: false,
    });
    const done = targetEvents(boardTask({ laneId: 'closed' }), sets, false);
    expect(done).toMatchObject({ approved: true, built: true, proven: true, done: true });
  });
});

describe('dependencies read as block kinds', () => {
  test('a stored shipped waits for the build, exactly as before', () => {
    const blocker = workTask({ stage: 'work' }, { id: 'F2' });
    const built = workTask({ stage: 'built', milestones: { builtAt: NOW } }, { id: 'F2' });
    expect(blockedBy(waiter(dep('F2', 'shipped')), index(blocker), sets)).toEqual([{ id: 'F2' }]);
    expect(blockedBy(waiter(dep('F2', 'shipped')), index(built), sets)).toEqual([]);
  });

  test('build-after is the same as shipped, spec-after waits for approval, done-after for done', () => {
    const built = workTask({ stage: 'built', milestones: { builtAt: NOW } }, { id: 'F2' });
    const inSpec = workTask({ stage: 'spec' }, { id: 'F2' });
    expect(blockedBy(waiter(dep('F2', 'build-after')), index(built), sets)).toEqual([]);
    expect(blockedBy(waiter(dep('F2', 'spec-after')), index(inSpec), sets)).toEqual([{ id: 'F2' }]);
    expect(blockedBy(waiter(dep('F2', 'spec-after')), index(built), sets)).toEqual([]);
    expect(blockedBy(waiter(dep('F2', 'done-after')), index(built), sets)).toEqual([{ id: 'F2' }]);
    expect(blockedBy(waiter(dep('F2', 'done-after')), index(workTask({ stage: 'done' }, { id: 'F2' })), sets)).toEqual(
      [],
    );
  });

  test('freedBy beats the kind', () => {
    const built = workTask({ stage: 'built', milestones: { builtAt: NOW } }, { id: 'F2' });
    expect(blockedBy(waiter(dep('F2', 'done-after', { freedBy: 'built' })), index(built), sets)).toEqual([]);
  });

  test('a kind of your own is held until a person frees it', () => {
    const done = workTask({ stage: 'done' }, { id: 'F2' });
    expect(blockedBy(waiter(dep('F2', 'legal-review')), index(done), sets)).toEqual([{ id: 'F2' }]);
    expect(blockedBy(waiter(dep('F2', 'legal-review', { freedAt: NOW })), index(done), sets)).toEqual([]);
  });

  test('an owner override frees it', () => {
    const override = { by: 'owner', reason: 'fine', at: NOW } as const;
    expect(blockedBy(waiter(dep('F2', 'done-after', { override })), index(workTask({}, { id: 'F2' })), sets)).toEqual(
      [],
    );
  });
});

describe('a dangling block', () => {
  test.each([
    ['a missing task', undefined],
    ['a dropped task', boardTask({ id: 'F2', dropped: { reason: 'no', at: NOW } })],
    ['a superseded task', workTask({ stage: 'superseded' }, { id: 'F2' })],
    ['a failed task', workTask({ stage: 'failed' }, { id: 'F2' })],
  ])('on %s still holds the waiter and is reported', (_name, blocker) => {
    const all = index(...(blocker === undefined ? [] : [blocker]));
    const task = waiter(dep('F2', 'build-after'));
    expect(blockedBy(task, all, sets)).toEqual([{ id: 'F2' }]);
    expect(danglingBy(task, all, sets)).toEqual([{ id: 'F2' }]);
    expect(dependencyStatus(task.dependsOn[0] as BoardDependency, all, sets)).toBe('dangling');
  });

  test('a block on a finished task is not dangling', () => {
    const task = waiter(dep('F2', 'done-after'));
    expect(danglingBy(task, index(workTask({ stage: 'done' }, { id: 'F2' })), sets)).toEqual([]);
  });

  // 3487 round 3: a make task at built, proven or done with no milestone frees what waits for its build, and a wait on it
  // is never dangling (the task is not "done without ever being built").
  test.each([
    ['built', 'build-after'],
    ['proven', 'build-after'],
    ['done', 'build-after'],
    ['built', 'shipped'],
    ['proven', 'shipped'],
    ['done', 'shipped'],
    ['proven', 'proven-after'],
    ['work', 'spec-after'],
    ['done', 'spec-after'],
  ])('a make task at stage %s with no milestone frees a %s wait and it is not dangling', (stage, until) => {
    const blocker = workTask({ stage } as never, { id: 'F2' });
    const task = waiter(dep('F2', until));
    expect(blockedBy(task, index(blocker), sets)).toEqual([]);
    expect(danglingBy(task, index(blocker), sets)).toEqual([]);
  });

  test('a released wait on a make task at done waits for a linked release, then is freed, and is never dangling', () => {
    const blocker = workTask({ stage: 'done' }, { id: 'F2' });
    for (const until of ['released', 'release-after']) {
      const task = waiter(dep('F2', until));
      expect(blockedBy(task, index(blocker), sets)).toEqual([{ id: 'F2' }]);
      const shipped = workTask({ stage: 'done' }, { id: 'F2', links: { ...blocker.links, prs: [releasedPr()] } });
      expect(blockedBy(task, index(shipped), sets)).toEqual([]);
    }
  });

  test('the view wears the badge', () => {
    const task = workTask({ stage: 'work' }, { id: 'F1', dependsOn: [dep('F9', 'build-after')] });
    const view = deriveView(task, {
      index: index(task),
      laneSets: sets,
      activity: new Map(),
      asks: new Map(),
      now: NOW,
    });
    expect(view.badges).toEqual(['blocked', 'dangling']);
  });
});

describe('blocks on the world', () => {
  const task = boardTask();

  test('a block is kept with its kind, note and the event that frees it', () => {
    const write = putWorldBlock(task, { kind: 'decision', note: 'pick the carrier' }, NOW);
    expect(write.worldBlocks).toEqual([
      { kind: 'decision', on: null, freedBy: 'owner-decision', since: NOW, note: 'pick the carrier' },
    ]);
    expect(write.event).toEqual({ type: 'blocked', kind: 'decision', reason: 'pick the carrier' });
  });

  test('a kind of your own frees by itself unless told otherwise', () => {
    const write = putWorldBlock(
      task,
      { kind: 'legal-review', note: 'contract', freedBy: 'signed', nudgeAt: '2027-01-01T00:00:00.000Z' },
      NOW,
    );
    expect(write.worldBlocks[0]).toMatchObject({
      kind: 'legal-review',
      freedBy: 'signed',
      nudgeAt: '2027-01-01T00:00:00.000Z',
    });
  });

  test('two open blocks of one kind are refused; a freed one makes room', () => {
    const once = { ...task, worldBlocks: [...putWorldBlock(task, { kind: 'access', note: 'login' }, NOW).worldBlocks] };
    expect(() => putWorldBlock(once, { kind: 'access', note: 'again' }, NOW)).toThrow(
      'already has an open access block',
    );
    const freed = { ...once, worldBlocks: [...freeWorldBlock(once, 'access', undefined).worldBlocks] };
    expect(putWorldBlock(freed, { kind: 'access', note: 'again' }, NOW).worldBlocks).toHaveLength(1);
  });

  test('a nudge in the past is refused', () => {
    expect(() => putWorldBlock(task, { kind: 'event', note: 'x', nudgeAt: NOW }, NOW)).toThrow('not in the future');
  });

  test('freeing moves the block to history (the event) and out of the list; an absent kind is refused', () => {
    const once = { ...task, worldBlocks: [...putWorldBlock(task, { kind: 'access', note: 'login' }, NOW).worldBlocks] };
    const write = freeWorldBlock(once, 'access', 'granted');
    expect(write.worldBlocks).toEqual([]);
    expect(write.event).toEqual({ type: 'unblocked', kind: 'access', reason: 'granted' });
    expect(() => freeWorldBlock(once, 'decision', undefined)).toThrow('no open decision block');
  });

  test('freeing a block on a task takes the dependency out of the list', () => {
    const task1 = waiter(dep('F2', 'build-after'));
    expect(freeDependency(task1, 'build-after', { id: 'F2' }, MACHINE)).toEqual([]);
    expect(() => freeDependency(task1, 'done-after', { id: 'F2' }, MACHINE)).toThrow('no open done-after block on &F2');
  });
});

describe('a cycle of open blocks is refused at write', () => {
  const chain = (): Task[] => [
    boardTask({ id: 'F1', dependsOn: [dep('F2', 'build-after')] }),
    boardTask({ id: 'F2', dependsOn: [dep('F3', 'done-after')] }),
    boardTask({ id: 'F3' }),
  ];

  test('F3 waiting on F1 closes the loop and the refusal shows it', () => {
    expect(blockCycle(index(...chain()), 'F3', { id: 'F1' })).toBe('&F3 -> &F1 -> &F2 -> &F3');
  });

  test('a block on itself is the shortest loop', () => {
    expect(blockCycle(index(...chain()), 'F1', { id: 'F1' })).toBe('&F1 -> &F1');
  });

  test('an edge that does not close a loop is fine, and so is one on another machine', () => {
    expect(blockCycle(index(...chain()), 'F1', { id: 'F3' })).toBeNull();
    expect(blockCycle(index(...chain()), 'F3', { id: 'F1', machineId: 'elsewhere' })).toBeNull();
  });

  test('a freed block is history, not an edge', () => {
    const tasks = [
      boardTask({ id: 'F1', dependsOn: [dep('F2', 'build-after', { freedAt: NOW })] }),
      boardTask({ id: 'F2' }),
    ];
    expect(blockCycle(index(...tasks), 'F2', { id: 'F1' })).toBeNull();
  });
});

describe('the cycle rule is one lazy view per board (round 9)', () => {
  test('a card is read at most once however many questions are asked, and a card no walk reaches is never read', () => {
    // Arrange: F1 -> F2 -> F3, and F4..F50 that nothing reaches.
    const tasks = [
      boardTask({ id: 'F1', dependsOn: [dep('F2', 'build-after')] }),
      boardTask({ id: 'F2', dependsOn: [dep('F3', 'done-after')] }),
      boardTask({ id: 'F3' }),
      ...Array.from({ length: 47 }, (_, n) => boardTask({ id: `F${String(n + 4)}` as Task['id'] })),
    ];
    const read: string[] = [];
    const check = cycleCheck(index(...tasks), (task, board) => {
      read.push(task.id);
      return effectiveBlocks(task, board);
    });

    // Act
    const answers = [
      check('F3', { id: 'F1' }),
      check('F3', { id: 'F1' }),
      check('F1', { id: 'F3' }),
      check('F9', { id: 'F2' }),
      check('F3', { id: 'nothing' as Task['id'] }),
    ];

    // Assert
    expect(answers).toEqual(['&F3 -> &F1 -> &F2 -> &F3', '&F3 -> &F1 -> &F2 -> &F3', null, null, null]);
    expect(read.toSorted()).toEqual(['F1', 'F2', 'F3']);
  });
});

describe('the actions', () => {
  const context = (all: BoardIndex): TaskContext => ({
    now: NOW,
    actor: { kind: 'owner' },
    standing: 'owner',
    laneSet: lanes(PROJECT),
    index: all,
    laneSets: sets,
  });
  const run = (task: Task, action: unknown, others: Task[] = []): Task => {
    const outcome = applyAction(task, action as never, context(index(task, ...others)));
    if (outcome.task === null) throw new Error('the action changed nothing');
    return outcome.task;
  };
  const f2 = (): Task => boardTask({ id: 'F2' });

  test('block --kind --on writes a dependency of that kind with when and why', () => {
    const next = run(
      boardTask({ id: 'F1' }),
      { action: 'block', reason: 'needs the API', kind: 'build-after', on: { id: 'F2' } },
      [f2()],
    );
    expect(next.dependsOn).toEqual([{ task: { id: 'F2' }, until: 'build-after', since: NOW, note: 'needs the API' }]);
    expect(next.history.at(-1)).toMatchObject({ type: 'depended', until: 'build-after' });
  });

  test('block --kind with no task is a block on the world', () => {
    const next = run(boardTask({ id: 'F1' }), { action: 'block', reason: 'owner picks', kind: 'decision' });
    expect(next.worldBlocks).toHaveLength(1);
    expect(next.blocked).toBeNull();
    expect(next.history.at(-1)).toMatchObject({ type: 'blocked', kind: 'decision' });
  });

  test('block with no kind is the old external wait', () => {
    const next = run(boardTask({ id: 'F1' }), { action: 'block', reason: 'waiting' });
    expect(next.blocked).toMatchObject({ on: 'external', reason: 'waiting' });
    expect(next.worldBlocks).toBeUndefined();
  });

  test('unblock --kind frees the world block, and --on frees the dependency', () => {
    const blocked = run(boardTask({ id: 'F1' }), { action: 'block', reason: 'owner picks', kind: 'decision' });
    const freed = run(blocked, { action: 'unblock', kind: 'decision', reason: 'picked' });
    expect(freed.worldBlocks).toEqual([]);
    expect(freed.history.at(-1)).toMatchObject({ type: 'unblocked', kind: 'decision', reason: 'picked' });
    const waiting = run(boardTask({ id: 'F1' }), { action: 'depend', task: { id: 'F2' }, until: 'done-after' }, [f2()]);
    const released = run(waiting, { action: 'unblock', kind: 'done-after', on: { id: 'F2' } }, [f2()]);
    expect(released.dependsOn).toEqual([]);
    expect(released.history.at(-1)).toMatchObject({ type: 'unblocked', kind: 'done-after', on: { id: 'F2' } });
  });

  test('unblock --kind of a block that is not there is refused', () => {
    expect(() => run(boardTask({ id: 'F1' }), { action: 'unblock', kind: 'decision' })).toThrow(
      'no open decision block',
    );
  });

  test('a new kind closing a loop is refused with the path', () => {
    const f2Waits = boardTask({ id: 'F2', dependsOn: [dep('F1', 'build-after')] });
    expect(() =>
      run(boardTask({ id: 'F1' }), { action: 'depend', task: { id: 'F2' }, until: 'build-after' }, [f2Waits]),
    ).toThrow('&F1 -> &F2 -> &F1');
  });

  test.each(['done-after', 'shipped'])(
    'the %s writer sees a stored hold after undepend, and still sees it once the legacy child closes (it can reopen)',
    until => {
      const parent = workTask({
        discovery: { assumptions: [], outcome: { outcome: 'fanned-out', children: ['F2'] } },
      });
      const child = boardTask({ id: 'F2' });
      const action = { action: 'depend', task: { id: 'F1' }, until };
      expect(() => run(child, action, [parent])).toThrow('&F2 -> &F1 -> &F2');
      expect(() => run({ ...child, laneId: 'closed' }, action, [parent])).toThrow('&F2 -> &F1 -> &F2');
    },
  );

  // 3492 round 8 #2: the hold survives the child's close, so the cycle is refused at the write that would add it.
  test('a closed legacy fan-out child cannot be made to wait on its parent, so reopening it never closes a loop', () => {
    const parent = workTask({
      discovery: { assumptions: [], outcome: { outcome: 'fanned-out', children: ['F2'] } },
    });
    const closed = boardTask({ id: 'F2', laneId: 'closed' });
    expect(() => run(closed, { action: 'depend', task: { id: 'F1' }, until: 'done-after' }, [parent])).toThrow('cycle');
  });

  describe('reopen of a dropped child brings its recorded hold back, under the one cycle rule', () => {
    const dropped = { reason: 'not needed', at: NOW };
    const reopen = { action: 'reopen', to: 'todo', reason: 'needed after all', ask: { text: 'again', source: 'chat' } };
    const parent = (): Task =>
      workTask({
        discovery: { assumptions: [], outcome: { outcome: 'fanned-out', children: ['F2'] } },
      });

    test('refuses a reopen that would close a loop, naming it like depend does', () => {
      // F2 waits on F1 (written while F2 was dropped, so the hold did not count); reopening F2 revives F1 -> F2.
      const child = boardTask({ id: 'F2', dropped, dependsOn: [dep('F1', 'done-after')] });
      expect(() => run(child, reopen, [parent()])).toThrow('that dependency would close a cycle: &F1 -> &F2 -> &F1');
    });

    test('reopens when no loop would close, and when the dropped task has no holder', () => {
      const clean = boardTask({ id: 'F2', dropped });
      expect(run(clean, reopen, [parent()]).dropped).toBeNull();
      expect(run(clean, reopen, []).dropped).toBeNull();
    });

    test('an ordinary reopen of a task that is not dropped asks nothing of the graph', () => {
      const child = boardTask({ id: 'F2', laneId: 'closed', dependsOn: [dep('F1', 'done-after')] });
      expect(run(child, reopen, [parent()]).laneId).toBe('todo');
    });
  });
  test('the older spelling shares the effective cycle walk', () => {
    const f2Waits = boardTask({ id: 'F2', dependsOn: [dep('F1', 'shipped')] });
    expect(() => run(boardTask({ id: 'F1' }), { action: 'depend', task: { id: 'F2' } }, [f2Waits])).toThrow('cycle');
  });
});

function releasedPr(): Task['links']['prs'][number] {
  return { ...mergedPr(), releasedIn: { version: '1.0.0', tag: 'v1.0.0', at: NOW } };
}

function mergedPr(): Task['links']['prs'][number] {
  return {
    url: 'https://github.com/kirinnee/ferretry/pull/1',
    number: 1,
    repo: 'kirinnee/ferretry',
    state: 'merged',
    draft: false,
    checks: 'passing',
    mergedAt: NOW,
    mergeSha: 'a'.repeat(40),
    releasedIn: null,
    polledAt: NOW,
  };
}
