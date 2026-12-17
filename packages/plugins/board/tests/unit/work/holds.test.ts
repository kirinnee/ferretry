import { describe, it } from 'bun:test';
import should from 'should';
import type { TaskId } from '../../../contract/index.ts';
import { childFinished, holdsOf } from '../../../daemon/lib/work/holds.ts';
import { boardTask } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';

const F1 = { id: 'F1' as TaskId };
const child = (id: string, work: Parameters<typeof workTask>[0]) => workTask(work, { id: id as TaskId, parent: F1 });

describe('childFinished', () => {
  it('should finish a Work child at done, and one that ended without being done, but not one that is only built', () => {
    // Assert
    should(childFinished(child('F2', { kind: 'make', stage: 'done' }), false)).equal(true);
    should(childFinished(child('F2', { kind: 'make', stage: 'built', milestones: { builtAt: 'x' } }), false)).equal(
      false,
    );
    should(childFinished(child('F2', { kind: 'act', stage: 'dropped' }), false)).equal(true);
    should(
      childFinished(boardTask({ id: 'F2', dropped: { reason: 'no', at: '2026-12-16T00:00:00.000Z' } }), false),
    ).equal(true);
  });

  it('should finish a child with no Work block where its lane is closed, and not elsewhere', () => {
    // Assert
    should(childFinished(boardTask({ id: 'F2' }), true)).equal(true);
    should(childFinished(boardTask({ id: 'F2' }), false)).equal(false);
  });
});

describe('holdsOf', () => {
  it('should read each hold from the child that names this task, and from the stored fan-out', () => {
    // Arrange
    const mitigation = child('F2', { kind: 'act', stage: 'work', origin: { kind: 'mitigation', of: 'F1' } });
    const scoping = child('F3', { kind: 'find-out', stage: 'work', origin: { kind: 'scoping', of: 'F1' } });
    const other = child('F4', { kind: 'act', stage: 'work', origin: { kind: 'mitigation', of: 'F9' } });
    const plain = child('F5', { kind: 'make', stage: 'work' });
    const done = child('F6', { kind: 'act', stage: 'done', origin: { kind: 'mitigation', of: 'F1' } });

    // Act
    const holds = holdsOf(
      F1,
      [mitigation, scoping, other, plain, done],
      ['F7', 'F8'],
      [child('F7', { kind: 'make', stage: 'built' })],
      () => false,
    );

    // Assert
    should(holds.mitigation).deepEqual([{ id: 'F2' }]);
    should(holds.scoping).deepEqual([{ id: 'F3' }]);
    // F7 is built, not done; F8 cannot be read, and nothing says it finished
    should(holds.fanned).deepEqual([{ id: 'F7' }, { id: 'F8' }]);
  });
});
