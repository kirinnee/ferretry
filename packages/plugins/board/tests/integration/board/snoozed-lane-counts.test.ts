/**
 * The lane counts split a stored lane into its open and its snoozed tasks, on the real store and a real file. A snoozed old
 * task stays stored under its old lane and reads as Parked, so a lane header needs both numbers.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import type { Task, TaskId } from '../../../contract/index.ts';
import { CountsReader } from '../../../daemon/find/index.ts';
import { PROJECT, boardTask } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { workTask } from '../../support/work.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const NOW = Date.parse('2026-12-16T00:00:00.000Z');
const snooze = (until: string, laneId: string) => ({ until, laneId }) as Task['snoozed'];

const open = async (tasks: readonly Task[]) => {
  const rig = await boardDbRig();
  rigs.push(rig);
  for (const task of tasks) await rig.store.write(task.id as TaskId, async () => ({ task, result: null }));
  return rig;
};

describe('snoozed lane counts', () => {
  it('should count a task snoozed in its own lane, and only while the snooze holds', async () => {
    // Arrange
    const rig = await open([
      boardTask({ id: 'F1', laneId: 'implement', snoozed: snooze('2099-01-01T00:00:00.000Z', 'implement') }),
      // The deadline has passed: the task is woken and reads as its lane says.
      boardTask({ id: 'F2', laneId: 'implement', snoozed: snooze('2026-12-01T00:00:00.000Z', 'implement') }),
      // Moved since: the snooze names another lane, so it no longer holds.
      boardTask({ id: 'F3', laneId: 'review', snoozed: snooze('2099-01-01T00:00:00.000Z', 'implement') }),
      boardTask({ id: 'F4', laneId: 'implement' }),
    ]);

    // Act
    const snoozed = await rig.store.snoozedCounts(PROJECT, NOW);
    const lanes = await rig.store.laneCounts(PROJECT);

    // Assert
    should(snoozed).eql({ implement: 1 });
    should(lanes.implement).equal(3);
  });

  it('should count a dropped task by the lane it is stored in, apart from the lane count', async () => {
    // Arrange: a dropped task is left out of the lane count and read as Done wherever it is stored
    const drop = { at: '2026-12-01T00:00:00.000Z', reason: 'no' };
    const rig = await open([
      boardTask({ id: 'F1', laneId: 'implement', dropped: drop }),
      boardTask({ id: 'F2', laneId: 'implement', dropped: drop }),
      boardTask({ id: 'F3', laneId: 'closed', dropped: drop }),
      boardTask({ id: 'F4', laneId: 'implement' }),
      boardTask({ id: 'F5', laneId: 'review', visibility: 'private', dropped: drop }),
    ]);

    // Act
    const dropped = await rig.store.droppedCounts(PROJECT);
    const lanes = await rig.store.laneCounts(PROJECT);

    // Assert
    should(dropped).eql({ closed: 1, implement: 2 });
    should(lanes).eql({ implement: 1 });
  });

  it('should leave a Work task out', async () => {
    // Arrange
    const rig = await open([
      workTask({ stage: 'work' }, { id: 'F1', laneId: 'doing', snoozed: snooze('2099-01-01T00:00:00.000Z', 'doing') }),
    ]);

    // Act
    const snoozed = await rig.store.snoozedCounts(PROJECT, NOW);

    // Assert
    should(snoozed).eql({});
  });

  it('should be answered by the counts read beside each lane count', async () => {
    // Arrange
    const rig = await open([
      boardTask({ id: 'F1', laneId: 'implement', snoozed: snooze('2099-01-01T00:00:00.000Z', 'implement') }),
      boardTask({ id: 'F2', laneId: 'implement' }),
      boardTask({ id: 'F3', laneId: 'review', dropped: { at: '2026-12-01T00:00:00.000Z', reason: 'no' } }),
    ]);
    const reader = new CountsReader({
      store: rig.store,
      header: async () => ({ counts: { closedHidden: 0, stale: 0, orphaned: 0, active: 0 }, quarantined: [] }),
      projects: async () => [PROJECT],
      nowMs: () => NOW,
    });

    // Act
    const answer = await reader.counts({ state: 'open' } as never);

    // Assert
    should(answer.lanes[PROJECT]).eql({ implement: 2 });
    should(answer.snoozed?.[PROJECT]).eql({ implement: 1 });
    should(answer.dropped?.[PROJECT]).eql({ review: 1 });
  });
});
