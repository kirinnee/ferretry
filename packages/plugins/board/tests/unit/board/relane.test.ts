import { describe, it } from 'bun:test';
import should from 'should';
import type { TaskId } from '../../../contract/index.ts';
import { BoardService } from '../../../daemon/lib/board/index.ts';
import { boardTask, MemoryBoardStore, world } from './support.ts';

/** `relane`: the card is written again, unchanged, so the page reads it afresh (the line of its loop changed). */
describe('writing a card again because the line of its loop changed', () => {
  it('should write the task unchanged and tell the fleet that its project changed', async () => {
    // Arrange
    const task = boardTask({ id: 'F1' as TaskId });
    const store = new MemoryBoardStore([task]);
    const ports = world({ store });

    // Act
    await new BoardService(ports).relane('F1' as TaskId);

    // Assert
    should(store.writes).have.length(1);
    should(store.writes[0]).eql(task);
    should(ports.changes.events.map(each => each.event.taskIds)).eql([['F1']]);
  });

  it('should leave a task that is gone alone: nothing is written and nobody is told', async () => {
    // Arrange
    const store = new MemoryBoardStore([]);
    const ports = world({ store });

    // Act
    await new BoardService(ports).relane('F9' as TaskId);

    // Assert
    should(store.writes).have.length(0);
    should(ports.changes.events).have.length(0);
  });
});
