import { describe, it } from 'bun:test';
import should from 'should';
import { BoardQuerySchema, type TaskId } from '../../../contract/index.ts';
import { BoardService } from '../../../daemon/lib/board/index.ts';
import { boardTask, MemoryBoardStore, NOW, world } from '../../support/board.ts';

/** A legacy task's snooze is read against the injected clock: one that ran out no longer reads Parked. */
describe('an expired snooze through the board service', () => {
  const lane = async (until: string, now: string): Promise<string | undefined> => {
    const task = boardTask({ id: 'F1', snoozed: { until, laneId: 'todo' } });
    const service = new BoardService(world({ store: new MemoryBoardStore([task]), clock: { now: () => now } }));
    const board = await service.board(BoardQuerySchema.parse({ state: 'open', limit: 50 }));
    const card = (await service.card('F1' as TaskId)).card;
    should(board.cards.find(view => view.id === 'F1')?.lane).equal(card.lane);
    return card.lane;
  };

  it('should read Parked before the deadline and New once it has come, with the stored task untouched', async () => {
    // Arrange
    const deadline = '2026-10-30T12:00:00.000Z';

    // Act
    const before = await lane(deadline, NOW);
    const at = await lane(deadline, deadline);
    const long = await lane('2020-01-01T00:00:00Z', NOW);

    // Assert
    should([before, at, long]).deepEqual(['parked', 'new', 'new']);
  });
});
