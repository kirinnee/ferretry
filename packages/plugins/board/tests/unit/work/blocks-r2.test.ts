/**
 * Work wiring E4, fix round 2: one test per case the second review named (3487 round 2), over the pure rules.
 */
import { describe, expect, test } from 'bun:test';
import {
  BoardIndex,
  applyAction,
  blockedBy,
  danglingBy,
  type TaskContext,
  targetEvents,
} from '../../../daemon/lib/board/index.ts';
import { type NonCardBlock, type Task, factsOf, openNonCardBlocks } from '../../../contract/index.ts';
import { freeWorldBlock, putExternalWait, putWorldBlock } from '../../../daemon/lib/work/blocks-service.ts';
import { boardTask, lanes, MACHINE, NOW, PROJECT } from '../board/support.ts';
import { workTask } from '../../support/work.ts';

const sets = new Map([[PROJECT, lanes(PROJECT)]]);
const context = (all: BoardIndex): TaskContext => ({
  now: NOW,
  actor: { kind: 'owner' },
  standing: 'owner',
  laneSet: lanes(PROJECT),
  index: all,
  laneSets: sets,
});
const run = (task: Task, action: unknown, others: Task[] = []): Task => {
  const outcome = applyAction(task, action as never, context(new BoardIndex([task, ...others], MACHINE)));
  if (outcome.task === null) throw new Error('the action changed nothing');
  return outcome.task;
};
const wait = (note: string): NonCardBlock => ({
  kind: 'someone-else',
  on: null,
  freedBy: 'by-hand',
  since: '2026-10-01T00:00:00.000Z',
  note,
});
const legacy = { on: 'external', reason: 'old words', since: '2026-09-01T00:00:00.000Z' } as const;
const f1 = (over: Partial<Task> = {}): Task => boardTask({ id: 'F1', ...over });
const open = (task: Task): number => openNonCardBlocks(task).filter(block => block.kind === 'someone-else').length;

describe('proven is a recorded proof, never the act of finishing', () => {
  test('a make task done with no proof does not free proven-after; one with a recorded proof does', () => {
    const built = { builtAt: NOW };
    expect(targetEvents(workTask({ stage: 'done', milestones: built }), sets, false).proven).toBe(false);
    expect(targetEvents(workTask({ stage: 'done', milestones: { ...built, provenAt: NOW } }), sets, false).proven).toBe(
      true,
    );
    expect(targetEvents(workTask({ stage: 'proven', milestones: built }), sets, false).proven).toBe(true);
    expect(targetEvents(workTask({ kind: 'act', stage: 'done' }), sets, false).proven).toBe(false);
  });
});

describe('one open wait on the world per kind, on the typed and the bare write alike', () => {
  test('a bare block after a typed someone-else updates that wait: still ONE, and one unblock frees it', () => {
    const typed = run(f1(), { action: 'block', reason: 'typed', kind: 'someone-else' });
    const bare = run(typed, { action: 'block', reason: 'legacy' });
    expect(open(bare)).toBe(1);
    expect(bare.blocked).toBeNull();
    expect(bare.worldBlocks?.[0]).toMatchObject({ kind: 'someone-else', note: 'legacy', since: NOW });
    const freed = run(bare, { action: 'unblock', kind: 'someone-else' });
    expect(openNonCardBlocks(freed)).toEqual([]);
  });

  test('a bare block when the old field is the only wait still sets that field again', () => {
    const next = run(f1({ blocked: legacy }), { action: 'block', reason: 'newer words' });
    expect(next.blocked).toEqual({ on: 'external', reason: 'newer words', since: NOW });
    expect(next.worldBlocks).toBeUndefined();
  });

  test('a typed block while the old field holds the wait is refused', () => {
    expect(() => run(f1({ blocked: legacy }), { action: 'block', reason: 'x', kind: 'someone-else' })).toThrow(
      'already has an open someone-else block',
    );
  });

  test('a bare block on an older record that holds both updates both', () => {
    const both = f1({ blocked: legacy, worldBlocks: [wait('typed')] });
    const next = run(both, { action: 'block', reason: 'fresh' });
    expect(next.blocked).toMatchObject({ reason: 'fresh', since: NOW });
    expect(next.worldBlocks?.[0]).toMatchObject({ note: 'fresh' });
  });

  test('putExternalWait leaves a closed entry of the kind alone', () => {
    const closed: NonCardBlock = { ...wait('done'), freedAt: NOW } as NonCardBlock;
    const put = putExternalWait(f1({ worldBlocks: [closed] }), 'new', NOW);
    expect(put.blocked).toMatchObject({ reason: 'new' });
    expect(put.worldBlocks).toBeUndefined();
  });

  test('on an older record that already holds two, one typed unblock frees every open entry of the kind', () => {
    const both = f1({ blocked: legacy, worldBlocks: [wait('typed'), wait('twice')] });
    expect(open(both)).toBe(3);
    const freed = run(both, { action: 'unblock', kind: 'someone-else', reason: 'done' });
    expect(freed.blocked).toBeNull();
    expect(openNonCardBlocks(freed)).toEqual([]);
  });

  test('the same for any kind: two open entries of a kind are both freed, other kinds stay', () => {
    const keep = { ...wait('stay'), kind: 'access' } as NonCardBlock;
    const two = f1({ worldBlocks: [wait('a'), wait('b'), keep] });
    expect(freeWorldBlock(two, 'someone-else', undefined).worldBlocks).toEqual([keep]);
  });

  test('a bare unblock frees a typed someone-else too, and refuses when there is no external wait', () => {
    const typed = run(f1(), { action: 'block', reason: 'typed', kind: 'someone-else' });
    const keep = putWorldBlock(typed, { kind: 'access', note: 'login' }, NOW);
    const withKeep = { ...typed, worldBlocks: [...keep.worldBlocks] };
    const freed = run(withKeep, { action: 'unblock' });
    expect(openNonCardBlocks(freed).map(block => block.kind)).toEqual(['access']);
    expect(() => run(freed, { action: 'unblock' })).toThrow('is not blocked');
    const old = run(f1({ blocked: legacy }), { action: 'unblock' });
    expect(old.blocked).toBeNull();
    expect(old.worldBlocks).toBeUndefined();
  });
});

describe('a typed unblock of a wait a file claim wrote', () => {
  const claimed = (): Task => {
    const task = f1({ dependsOn: [{ task: { id: 'F2' }, until: 'shipped' }] });
    return { ...task, facts: { ...factsOf(task), claimWaits: [{ id: 'F2' }] } };
  };

  test('is refused before any delete, naming undepend', () => {
    const task = claimed();
    expect(() =>
      run(task, { action: 'unblock', kind: 'build-after', on: { id: 'F2' } }, [boardTask({ id: 'F2' })]),
    ).toThrow('undepend');
    expect(task.dependsOn).toHaveLength(1);
  });

  test('a wait a person wrote (no claim) is still freed by a typed unblock', () => {
    const task = f1({ dependsOn: [{ task: { id: 'F2' }, until: 'shipped' }] });
    expect(run(task, { action: 'unblock', kind: 'build-after', on: { id: 'F2' } }).dependsOn).toEqual([]);
  });
});

describe('a block whose target can no longer produce its event (3487 round 2, 6)', () => {
  const sets2 = new Map([[PROJECT, lanes(PROJECT)]]);
  const waits = (until: string, freedBy?: string) =>
    f1({ dependsOn: [{ task: { id: 'F2' }, until, ...(freedBy === undefined ? {} : { freedBy }) }] });
  const view = (until: string, target: Task, freedBy?: string) => {
    const waiter = waits(until, freedBy);
    const all = new BoardIndex([waiter, target], MACHINE);
    return { held: blockedBy(waiter, all, sets2).length, dangling: danglingBy(waiter, all, sets2).length };
  };

  test.each([
    ['act', 'build-after', { kind: 'act', stage: 'done' }],
    ['find-out', 'proven-after', { kind: 'find-out', stage: 'done' }],
    ['find-out', 'build-after', { kind: 'find-out', stage: 'done' }],
    ['make done with no proof', 'proven-after', { stage: 'done', milestones: { builtAt: NOW } }],
    ['make done never proven by stage', 'proven-after', { stage: 'done' }],
  ] as const)('%s + %s holds the waiter and is reported dangling', (_name, until, work) => {
    expect(view(until, workTask(work, { id: 'F2' }))).toEqual({ held: 1, dangling: 1 });
  });

  test('the cases that CAN still happen stay open, and the ones that happened are freed', () => {
    expect(view('proven-after', workTask({ stage: 'built', milestones: { builtAt: NOW } }, { id: 'F2' }))).toEqual({
      held: 1,
      dangling: 0,
    });
    expect(view('release-after', workTask({ stage: 'done', milestones: { builtAt: NOW } }, { id: 'F2' }))).toEqual({
      held: 1,
      dangling: 0,
    });
    expect(view('done-after', workTask({ kind: 'act', stage: 'done' }, { id: 'F2' }))).toEqual({
      held: 0,
      dangling: 0,
    });
    expect(
      view('proven-after', workTask({ stage: 'done', milestones: { builtAt: NOW, provenAt: NOW } }, { id: 'F2' })),
    ).toEqual({
      held: 0,
      dangling: 0,
    });
  });

  test.each([
    ['act', 'build-after', undefined, 'is an act: it will never be built'],
    ['act', 'proven-after', undefined, 'is an act: it will never be proven'],
    ['find-out', 'proven-after', undefined, 'is a find-out: it will never be proven'],
    ['find-out', 'build-after', undefined, 'is a find-out: it will never be built'],
    ['act', 'legal-review', 'built', 'is an act: it will never be built'],
    ['act', 'shipped', 'built', 'is an act: it will never be built'],
  ] as const)('a block on %s with %s (freed by %s) is refused when written', (kind, until, freedBy, sentence) => {
    const target = workTask({ kind, stage: 'work' }, { id: 'F2' });
    expect(() =>
      run(f1(), { action: 'block', reason: 'x', kind: until, on: { id: 'F2' }, ...(freedBy ? { freedBy } : {}) }, [
        target,
      ]),
    ).toThrow(sentence);
  });

  test('what an act or find-out CAN produce, a make task, and the older spellings are accepted', () => {
    const act = workTask({ kind: 'act', stage: 'work' }, { id: 'F2' });
    const make = workTask({ stage: 'work' }, { id: 'F2' });
    expect(
      run(f1(), { action: 'block', reason: 'x', kind: 'done-after', on: { id: 'F2' } }, [act]).dependsOn,
    ).toHaveLength(1);
    expect(
      run(f1(), { action: 'block', reason: 'x', kind: 'proven-after', on: { id: 'F2' } }, [make]).dependsOn,
    ).toHaveLength(1);
    expect(run(f1(), { action: 'depend', task: { id: 'F2' }, until: 'shipped' }, [act]).dependsOn).toHaveLength(1);
    expect(
      run(f1(), { action: 'depend', task: { id: 'F2' }, until: 'shipped' }, [boardTask({ id: 'F2' })]).dependsOn,
    ).toHaveLength(1);
  });
});

// 3487 round 4: only a ship wait freed while the claims clash waives the clash order, and the event says so.
describe('a typed unblock waives a clash only when it frees a ship wait while the claims clash', () => {
  const clashing = (until: string): [Task, Task[]] => [
    f1({ files: ['x.ts'], dependsOn: [{ task: { id: 'F2' }, until }] }),
    // F2 claimed first: the queue holds F1 behind it (a unit that claimed later is not ahead)
    [boardTask({ id: 'F2', files: ['x.ts'], createdAt: '2026-01-01T00:00:00.000Z' })],
  ];
  const last = (task: Task) => task.history.at(-1) as { waives?: true; on?: unknown };

  test.each(['build-after', 'release-after', 'shipped', 'released'])('%s, claims clashing: waives', until => {
    const [task, others] = clashing(until);
    const freed = run(task, { action: 'unblock', kind: until, on: { id: 'F2' } }, others);
    expect(last(freed).waives).toBe(true);
    expect(factsOf(freed).released).toEqual([{ id: 'F2' }]);
  });

  test.each(['legal-review', 'decision', 'done-after', 'spec-after', 'proven-after', 'my-own-kind'])(
    '%s, claims clashing: never waives',
    until => {
      const [task, others] = clashing(until);
      const freed = run(task, { action: 'unblock', kind: until, on: { id: 'F2' } }, others);
      expect(last(freed).waives).toBeUndefined();
      expect(factsOf(freed).released).toEqual([]);
    },
  );

  test('a ship wait freed before any claim clashes does not waive', () => {
    const task = f1({ dependsOn: [{ task: { id: 'F2' }, until: 'build-after' }] });
    const freed = run(task, { action: 'unblock', kind: 'build-after', on: { id: 'F2' } }, [boardTask({ id: 'F2' })]);
    expect(last(freed).waives).toBeUndefined();
    expect(factsOf(freed).released).toEqual([]);
  });

  test('a ship wait freed when the other task claimed LATER does not waive: the queue never held it', () => {
    const task = f1({
      files: ['x.ts'],
      createdAt: '2026-01-01T00:00:00.000Z',
      dependsOn: [{ task: { id: 'F2' }, until: 'build-after' }],
    });
    const freed = run(task, { action: 'unblock', kind: 'build-after', on: { id: 'F2' } }, [
      boardTask({ id: 'F2', files: ['x.ts'] }),
    ]);
    expect(last(freed).waives).toBeUndefined();
    expect(factsOf(freed).released).toEqual([]);
    expect(freed.dependsOn).toEqual([]);
  });

  test('a freed non-ship wait while the claims clash comes back as the claim wait', () => {
    const [task, others] = clashing('decision');
    const freed = run(task, { action: 'unblock', kind: 'decision', on: { id: 'F2' } }, others);
    expect(freed.dependsOn.map(each => [each.task.id, each.until])).toEqual([['F2', 'shipped']]);
    expect(factsOf(freed).claimWaits).toEqual([{ id: 'F2' }]);
  });

  test('a ship wait on a task of another machine, or one this board does not hold, does not waive', () => {
    const other = { id: 'F2', machineId: 'elsewhere' };
    const remote = f1({ files: ['x.ts'], dependsOn: [{ task: other, until: 'build-after' }] });
    expect(last(run(remote, { action: 'unblock', kind: 'build-after', on: other })).waives).toBeUndefined();
    const missing = f1({ files: ['x.ts'], dependsOn: [{ task: { id: 'F9' }, until: 'build-after' }] });
    expect(last(run(missing, { action: 'unblock', kind: 'build-after', on: { id: 'F9' } })).waives).toBeUndefined();
  });
});
