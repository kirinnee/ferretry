/**
 * Work wiring E4, fix round 2: one test per case the second review named (3487 round 2), over the pure rules.
 */
import { describe, expect, test } from 'bun:test';
import { BoardIndex, applyAction, type TaskContext, targetEvents } from '../../../daemon/lib/board/index.ts';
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
