import { describe, it } from 'bun:test';
import should from 'should';
import type { TaskId } from '../../../contract/index.ts';
import { childFinished, effectiveBlocks, holdersOf, holdsOf, recordedHolds } from '../../../daemon/lib/work/holds.ts';
import { BoardIndex } from '../../../daemon/lib/board/graph.ts';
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

describe('effectiveBlocks', () => {
  it('should combine live dependencies and all recorded holds despite missing or overridden visible waits', () => {
    const parent = workTask(
      {
        made: ['F2', 'F3'],
        discovery: { assumptions: [], outcome: { outcome: 'fanned-out', children: ['F4', 'F5'] } },
      },
      {
        dependsOn: [
          {
            task: { id: 'F2' },
            until: 'done-after',
            override: { by: 'owner', at: 'now', reason: 'waive visible wait' },
          },
          { task: { id: 'F3' }, until: 'done-after', freedAt: 'now' },
          { task: { id: 'F6' }, until: 'build-after' },
          { task: { id: 'F7', machineId: 'remote' }, until: 'done-after' },
        ],
      },
    );
    const index = new BoardIndex(
      [
        parent,
        child('F2', { origin: { kind: 'mitigation', of: 'F1' } }),
        child('F3', { origin: { kind: 'scoping', of: 'F1' } }),
        child('F4', { stage: 'built' }),
      ],
      'local',
    );
    should(effectiveBlocks(parent, index).map(block => block.on)).deepEqual(['F6', 'F2', 'F3', 'F4', 'F5']);
  });

  it('should omit finished Work holds but keep a closed legacy task, which can reopen, and accept a task without Work', () => {
    const parent = workTask({
      made: ['F2'],
      discovery: { assumptions: [], outcome: { outcome: 'fanned-out', children: ['F3'] } },
    });
    const done = child('F2', { stage: 'done', origin: { kind: 'mitigation', of: 'F1' } });
    const legacy = boardTask({ id: 'F3', laneId: 'closed' });
    const index = new BoardIndex([parent, done, legacy], 'local');
    should(effectiveBlocks(parent, index).map(block => block.on)).deepEqual(['F3']);
    should(effectiveBlocks(legacy, index)).deepEqual([]);
  });

  it('should record no hold for a holder at a terminal stage (a finished task waits on nothing)', () => {
    const parent = workTask({
      stage: 'done',
      made: ['F2'],
      discovery: { assumptions: [], outcome: { outcome: 'fanned-out', children: ['F3'] } },
    });
    const index = new BoardIndex(
      [parent, child('F2', { origin: { kind: 'mitigation', of: 'F1' } }), boardTask({ id: 'F3' })],
      'local',
    );
    should(recordedHolds(parent, index)).deepEqual([]);
    should(effectiveBlocks(parent, index)).deepEqual([]);
  });

  it('should drop a hold on a dropped child: it holds nothing until it is reopened', () => {
    const parent = workTask({ discovery: { assumptions: [], outcome: { outcome: 'fanned-out', children: ['F3'] } } });
    const dropped = boardTask({ id: 'F3', dropped: { reason: 'no', at: '2026-12-16T00:00:00.000Z' } });
    should(recordedHolds(parent, new BoardIndex([parent, dropped], 'local'))).deepEqual([]);
  });
});

describe('holdersOf', () => {
  it('should name the tasks whose fan-out names the child, and none for any other child or the child itself', () => {
    const fan = workTask(
      { discovery: { assumptions: [], outcome: { outcome: 'fanned-out', children: ['F2'] } } },
      { id: 'F1' as TaskId },
    );
    const other = workTask({ discovery: { assumptions: [], outcome: { outcome: 'clear' } } }, { id: 'F4' as TaskId });
    const legacy = boardTask({ id: 'F2' });
    const index = new BoardIndex([fan, other, legacy, boardTask({ id: 'F3' })], 'local');
    should(holdersOf(legacy, index).map(task => task.id)).deepEqual(['F1']);
    should(holdersOf(boardTask({ id: 'F3' }), index)).deepEqual([]);
    should(holdersOf(fan, index)).deepEqual([]);
  });
});
