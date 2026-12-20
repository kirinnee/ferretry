/**
 * Work wiring E4, fix round 1: one test per case the reviews named (3487 round 1), written against the writes and reads the
 * board makes, not the pieces alone.
 */
import { describe, expect, test } from 'bun:test';
import { BoardIndex, applyAction, blockedBy, type TaskContext, targetEvents } from '../../../daemon/lib/board/index.ts';
import {
  CardActionRequestSchema,
  type BoardDependency,
  type Task,
  NO_FACTS,
  kindOfUntil,
  openNonCardBlocks,
} from '../../../contract/index.ts';
import { freeWorldBlock, putWorldBlock } from '../../../daemon/lib/work/blocks-service.ts';
import { freedEventOf } from '../../../daemon/lib/work/open.ts';
import { boardTask, lanes, MACHINE, NOW, PROJECT } from '../board/support.ts';
import { workTask } from '../../support/work.ts';

const sets = new Map([[PROJECT, lanes(PROJECT)]]);
const index = (...tasks: Task[]): BoardIndex => new BoardIndex(tasks, MACHINE);
const dep = (id: string, until: string, over: Partial<BoardDependency> = {}): BoardDependency => ({
  task: { id },
  until,
  ...over,
});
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
const f1 = (over: Partial<Task> = {}): Task => boardTask({ id: 'F1', ...over });
const f2 = (over: Partial<Task> = {}): Task => boardTask({ id: 'F2', ...over });
const block = (kind: string, over: object = {}) => ({
  action: 'block',
  reason: 'why',
  kind,
  on: { id: 'F2' },
  ...over,
});

describe('one block per (task, target); every write that leaves an entry open is judged for a cycle', () => {
  test('a block re-opened after it was freed is judged: it closes no loop that is not there', () => {
    // F1 waited on F2 (legal-review) and was freed; F2 now waits on F1 (build-after). F1 asks again with build-after.
    const stale = f1({ dependsOn: [dep('F2', 'legal-review', { freedAt: NOW })] });
    const other = f2({ dependsOn: [dep('F1', 'build-after')] });
    expect(() => run(stale, block('build-after'), [other])).toThrow('&F1 -> &F2 -> &F1');
  });

  test('a freed block of an older build is history: a new block on the same target replaces it', () => {
    const stale = f1({ dependsOn: [dep('F2', 'legal-review', { freedAt: NOW })] });
    const next = run(stale, block('build-after'), [f2()]);
    expect(next.dependsOn).toEqual([{ task: { id: 'F2' }, until: 'build-after', since: NOW, note: 'why' }]);
  });

  test('a second kind on the same target is refused and the first wait stays', () => {
    const waiting = f1({ dependsOn: [dep('F2', 'spec-after', { since: NOW })] });
    let thrown: unknown;
    try {
      run(waiting, block('build-after'), [f2()]);
    } catch (error) {
      thrown = error;
    }
    expect((thrown as Error).message).toBe('&F1 already waits on &F2 (spec-after): unblock it first');
    expect(waiting.dependsOn).toEqual([dep('F2', 'spec-after', { since: NOW })]);
  });

  test('a block of a kind REPLACES the daemon’s claim-time wait on its target, which the claim waits then forget', () => {
    const claimed = f1({
      dependsOn: [dep('F2', 'shipped')],
      facts: { ...NO_FACTS, claimWaits: [{ id: 'F2' as never }] },
    });
    const next = run(claimed, block('stack-after', { freedBy: 'merged' }), [f2()]);
    expect(next.dependsOn).toEqual([
      { task: { id: 'F2' }, until: 'stack-after', freedBy: 'merged', since: NOW, note: 'why' },
    ]);
    expect(next.facts?.claimWaits).toEqual([]);
    // The older spelling is not a replacement: it is still refused beside a claim wait of its own kind.
    expect(() => run(claimed, { action: 'depend', task: { id: 'F2' }, until: 'shipped' }, [f2()])).toThrow(
      'already depends on',
    );
  });

  test('a second kind cannot swap a done-after wait out for a spec-after one', () => {
    const waiting = f1({ dependsOn: [dep('F2', 'done-after', { since: NOW })] });
    expect(() => run(waiting, block('spec-after'), [f2()])).toThrow('already waits on &F2 (done-after)');
  });

  test('a kind change that would close a loop is refused before anything is written', () => {
    const waiting = f1({ dependsOn: [dep('F2', 'legal-review', { since: NOW })] });
    const other = f2({ dependsOn: [dep('F1', 'build-after')] });
    // the swap is refused as a second kind, and the loop is never written
    expect(() => run(waiting, block('build-after'), [other])).toThrow('unblock it first');
  });

  test('the older spelling still swaps shipped for released on one target, and the same kind twice is refused', () => {
    const waiting = f1({ dependsOn: [dep('F2', 'shipped')] });
    expect(run(waiting, { action: 'depend', task: { id: 'F2' }, until: 'released' }, [f2()]).dependsOn[0]?.until).toBe(
      'released',
    );
    expect(() => run(waiting, block('build-after'), [f2()])).toThrow('already depends on');
  });

  test('an edge freed by a derived event still counts for the cycle check (a task moved back re-opens it)', () => {
    // F2 waits on F1 (build-after) and F1 sits in Merged, so the wait reads freed now. F1 -> F2 must still be refused.
    const shipped = f1({ laneId: 'merged' });
    const waiting = f2({ laneId: 'implement', dependsOn: [dep('F1', 'build-after')] });
    expect(blockedBy(waiting, index(shipped, waiting), sets)).toEqual([]);
    expect(() => run(shipped, block('build-after'), [waiting])).toThrow('&F1 -> &F2 -> &F1');
  });

  test('the same for a spec-after wait on a task that has left the backlog', () => {
    const approved = f1({ laneId: 'implement' });
    const waiting = f2({ dependsOn: [dep('F1', 'spec-after')] });
    expect(blockedBy(waiting, index(approved, waiting), sets)).toEqual([]);
    expect(() => run(approved, block('spec-after'), [waiting])).toThrow('&F1 -> &F2 -> &F1');
  });

  test('an edge a person freed is history: no loop', () => {
    const waiting = f2({ dependsOn: [dep('F1', 'build-after', { freedAt: NOW })] });
    expect(run(f1(), block('build-after'), [waiting]).dependsOn).toHaveLength(1);
  });
});

describe('a freed block is read from its real event', () => {
  const act = (stage: 'done' | 'work') => workTask({ kind: 'act', stage }, { id: 'F2' });
  const waits = (until: string, over: Partial<BoardDependency> = {}) => f1({ dependsOn: [dep('F2', until, over)] });
  const held = (until: string, target: Task, over: Partial<BoardDependency> = {}): number =>
    blockedBy(waits(until, over), index(waits(until, over), target), sets).length;

  test.each(['build-after', 'proven-after', 'release-after'])(
    '%s is not freed by an act that is merely done',
    until => {
      expect(held(until, act('done'))).toBe(1);
    },
  );

  test('done-after is freed by a completed act', () => {
    expect(held('done-after', act('done'))).toBe(0);
    expect(held('done-after', act('work'))).toBe(1);
  });

  test('an explicit --freed-by names the real event too', () => {
    expect(held('legal-review', act('done'), { freedBy: 'built' })).toBe(1);
    expect(held('legal-review', act('done'), { freedBy: 'proven' })).toBe(1);
    expect(held('legal-review', act('done'), { freedBy: 'done' })).toBe(0);
  });

  test('the older shipped and released keep their old answer for a Work task: a finished act is shipped', () => {
    expect(held('shipped', act('done'))).toBe(0);
    expect(held('released', act('done'))).toBe(0);
    expect(held('shipped', act('work'))).toBe(1);
  });

  test('a make task: built at its build, proven at its proof, released at a linked release only', () => {
    const built = workTask({ stage: 'built', milestones: { builtAt: NOW } }, { id: 'F2' });
    expect(held('build-after', built)).toBe(0);
    expect(held('proven-after', built)).toBe(1);
    expect(held('release-after', built)).toBe(1);
    expect(targetEvents(built, sets, true).released).toBe(true);
    // a make task at done IS built (its stage says so), so a linked release frees it; with no release, nothing does
    expect(targetEvents(workTask({ stage: 'done' }, { id: 'F2' }), sets, true).released).toBe(true);
    expect(targetEvents(workTask({ stage: 'done' }, { id: 'F2' }), sets, false).released).toBe(false);
    expect(targetEvents(workTask({ stage: 'work' }, { id: 'F2' }), sets, true).released).toBe(false);
    expect(targetEvents(workTask({ stage: 'proven', milestones: { builtAt: NOW } }), sets, false).proven).toBe(true);
  });
});

describe('the old external wait is read as someone-else', () => {
  const external = (): Task => f1({ blocked: { on: 'external', reason: 'waiting on legal', since: NOW } });

  test('the typed read has it, and nothing is rewritten by reading', () => {
    const task = external();
    expect(openNonCardBlocks(task)).toEqual([
      { kind: 'someone-else', on: null, freedBy: 'outside-reply', since: NOW, note: 'waiting on legal' },
    ]);
    expect(task.worldBlocks).toBeUndefined();
    expect(task.blocked).not.toBeNull();
  });

  test('a typed unblock acts on it and clears the old record on that write', () => {
    const next = run(external(), { action: 'unblock', kind: 'someone-else', reason: 'they answered' });
    expect(next.blocked).toBeNull();
    expect(next.history.at(-1)).toMatchObject({ type: 'unblocked', kind: 'someone-else' });
  });

  test('a typed someone-else block while the old wait stands is refused as a duplicate', () => {
    expect(() => run(external(), { action: 'block', reason: 'again', kind: 'someone-else' })).toThrow(
      'already has an open someone-else block',
    );
  });
});

describe('custom kinds', () => {
  test.each(['constructor', 'toString', 'valueOf', 'hasOwnProperty'])('%s is a kind of its own', kind => {
    expect(kindOfUntil(kind)).toBe(kind);
    const waiting = run(f1(), { action: 'depend', task: { id: 'F2' }, until: kind }, [f2()]);
    expect(waiting.dependsOn[0]?.until).toBe(kind);
    const freed = run(waiting, { action: 'unblock', kind, on: { id: 'F2' } }, [f2()]);
    expect(freed.dependsOn).toEqual([]);
  });

  test('a kind named like an event, with no event of its own, waits for a person and not for the done target', () => {
    const done = workTask({ kind: 'act', stage: 'done' }, { id: 'F2' });
    const waiting = f1({ dependsOn: [dep('F2', 'done')] });
    expect(freedEventOf('done', undefined)).toBe('by-hand');
    expect(blockedBy(waiting, index(waiting, done), sets)).toEqual([{ id: 'F2' }]);
    const world = putWorldBlock(f1(), { kind: 'done', note: 'x' }, NOW).worldBlocks[0];
    expect(world).toMatchObject({ kind: 'done', freedBy: 'by-hand' });
  });

  test('the reserved legacy spellings are kinds of waiting on a task: shipped frees as build-after, none is a world kind', () => {
    const waiting = run(f1(), block('shipped'), [f2()]);
    expect(waiting.dependsOn[0]?.until).toBe('shipped');
    expect(run(waiting, { action: 'unblock', kind: 'shipped', on: { id: 'F2' } }, [f2()]).dependsOn).toEqual([]);
    expect(run(waiting, { action: 'unblock', kind: 'build-after', on: { id: 'F2' } }, [f2()]).dependsOn).toEqual([]);
    for (const kind of ['shipped', 'released'])
      expect(() => putWorldBlock(f1(), { kind, note: 'x' }, NOW)).toThrow('older spelling');
  });
});

describe('unblock names the whole reference and its kind', () => {
  test('a task of another machine with the same id is not the local one', () => {
    const waiting = f1({ dependsOn: [dep('F2', 'legal-review')] });
    expect(() =>
      run(waiting, { action: 'unblock', kind: 'legal-review', on: { id: 'F2', machineId: 'other' } }, [f2()]),
    ).toThrow('has no open legal-review block');
    // the local task named with this machine's own id is the same task
    const own = run(waiting, { action: 'unblock', kind: 'legal-review', on: { id: 'F2', machineId: MACHINE } }, [f2()]);
    expect(own.dependsOn).toEqual([]);
  });

  test('the action schema refuses an unblock that names a task and no kind', () => {
    expect(CardActionRequestSchema.safeParse({ action: 'unblock', on: { id: 'F2' } }).success).toBe(false);
    expect(CardActionRequestSchema.safeParse({ action: 'unblock', kind: 'a', on: { id: 'F2' } }).success).toBe(true);
    expect(CardActionRequestSchema.safeParse({ action: 'unblock' }).success).toBe(true);
  });

  test('a block reason longer than the note limit is refused at the request, not after', () => {
    const long = 'x'.repeat(501);
    expect(CardActionRequestSchema.safeParse({ action: 'block', kind: 'access', reason: long }).success).toBe(false);
    expect(CardActionRequestSchema.safeParse({ action: 'block', reason: long }).success).toBe(true);
  });
});

describe('the active list is bounded on its own', () => {
  test('64 blocks put and freed leave room for the next', () => {
    let task = f1();
    for (let n = 0; n < 64; n++) {
      const put = putWorldBlock(task, { kind: 'access', note: `n${String(n)}` }, NOW);
      task = { ...task, worldBlocks: [...put.worldBlocks] };
      task = { ...task, worldBlocks: [...freeWorldBlock(task, 'access', undefined).worldBlocks] };
    }
    expect(task.worldBlocks).toEqual([]);
    expect(putWorldBlock(task, { kind: 'access', note: 'next' }, NOW).worldBlocks).toHaveLength(1);
  });

  test("64 OPEN blocks still refuse the next, and an older build's freed entries do not count", () => {
    const open = Array.from({ length: 64 }, (_, n) => ({
      kind: `k${String(n)}`,
      on: null,
      freedBy: 'by-hand',
      since: NOW,
      note: 'x',
    }));
    expect(() => putWorldBlock(f1({ worldBlocks: open }), { kind: 'extra', note: 'x' }, NOW)).toThrow('64 open blocks');
    const old = open.map(block => ({ ...block, freedAt: NOW }));
    expect(putWorldBlock(f1({ worldBlocks: old }), { kind: 'extra', note: 'x' }, NOW).worldBlocks).toHaveLength(1);
  });

  test('a freed dependency leaves dependsOn, and the event keeps its target', () => {
    const next = run(
      f1({ dependsOn: [dep('F2', 'legal-review')] }),
      {
        action: 'unblock',
        kind: 'legal-review',
        on: { id: 'F2' },
      },
      [f2()],
    );
    expect(next.dependsOn).toEqual([]);
    expect(next.history.at(-1)).toMatchObject({ type: 'unblocked', kind: 'legal-review', on: { id: 'F2' } });
  });
});

describe('a nudge date in the past is refused on a block that names a task too', () => {
  test('block --on with a past nudge', () => {
    expect(() => run(f1(), block('build-after', { nudgeAt: '2000-01-01T00:00:00.000Z' }), [f2()])).toThrow(
      'not in the future',
    );
  });
});
