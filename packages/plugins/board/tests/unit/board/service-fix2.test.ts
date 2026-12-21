/**
 * B2 fix round 2 (rv2): the child-page cursor never skips events, and the reads that want one card or only lanes read no more than that.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { type Task, type TaskEvent, type TaskId } from '../../../contract/index.ts';
import { BoardService } from '../../../daemon/lib/board/index.ts';
import { historyCursor } from '../../../daemon/lib/board/working-index.ts';
import { boardTask, ferretActor, MemoryBoardStore, NOW, type ServiceWorld, world } from './support.ts';

const serviceWith = (tasks: readonly Task[], overrides: Partial<ServiceWorld> = {}) => {
  const ports = world({ store: new MemoryBoardStore(tasks), ...overrides });
  return { ports, service: new BoardService(ports) };
};

describe('the child-page cursor', () => {
  const actor = ferretActor('lead');
  const at = (seq: number, type: 'note' | 'ordered'): TaskEvent =>
    type === 'note'
      ? { seq, at: NOW, actor, type, text: `n${String(seq)}` }
      : { seq, at: NOW, actor, type, from: null, to: 1 };
  const withHistory = (history: readonly TaskEvent[]): Task => boardTask({ history: [...history] });
  const created = boardTask().history[0] as TaskEvent;

  it('should name no cursor when the history opens at the beginning and nothing is cut', () => {
    should(historyCursor(withHistory([created, at(2, 'note'), at(3, 'note')]), 5)).eql({});
  });

  it('should stop at the unbroken run of the newest events, not at a structural event beyond a gap', () => {
    // The window kept created, a structural event at 40 and a tail of 2 (a halved read): 489 and 490.
    const task = withHistory([created, at(40, 'ordered'), at(489, 'note'), at(490, 'note')]);

    // The newest 5 would land on seq 40 and skip 41…488: the cursor is where the run ends, 489.
    should(historyCursor(task, 5)).eql({ historyBefore: 489 });
  });

  it('should take the newest n of a long unbroken run', () => {
    const run = Array.from({ length: 10 }, (_, index) => at(index + 11, 'note'));

    should(historyCursor(withHistory([created, ...run]), 4)).eql({ historyBefore: 17 });
  });

  it('should name no cursor when the whole history is in hand from seq 1', () => {
    should(historyCursor(withHistory([created, at(2, 'note'), at(3, 'note')]), 2)).eql({ historyBefore: 2 });
    should(historyCursor(withHistory([created]), 5)).eql({});
  });
});

describe('the reads that want less than the board', () => {
  it('should read only the named cards,', async () => {
    // Arrange
    const { service } = serviceWith([boardTask({ id: 'F1' }), boardTask({ id: 'F2' })]);

    // Act
    const one = await service.snapshotOf(['F2' as TaskId]);
    const around = await service.snapshotAround('F1' as TaskId);

    // Assert
    should(one.cards.map(task => task.id)).eql(['F2']);
    should(around.cards.map(task => task.id)).eql(['F1']);
  });
});
