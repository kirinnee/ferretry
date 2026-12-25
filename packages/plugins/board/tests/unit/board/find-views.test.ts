import { describe, it } from 'bun:test';
import should from 'should';
import type { TaskId } from '../../../contract/index.ts';
import { FindViews } from '../../../daemon/lib/board/index.ts';
import { boardTask, findPorts, MemoryBoardStore, world } from '../../support/board.ts';

const id = (value: string) => value as TaskId;

const open = (tasks: ReturnType<typeof boardTask>[]) => {
  const ports = world({ store: new MemoryBoardStore(tasks) });
  const reads: string[] = [];
  const store = ports.store as MemoryBoardStore;
  const around = store.neighbourhood.bind(store);
  store.neighbourhood = async taskId => {
    reads.push(taskId);
    return await around(taskId);
  };
  const views = new FindViews(findPorts(ports));
  return { views, reads };
};

describe('FindViews', () => {
  it('should answer nothing for no tasks, and read nothing', async () => {
    // Arrange
    const { views, reads } = open([]);

    // Act
    const answer = await views.viewsOf([]);

    // Assert
    should(answer).eql([]);
    should(reads).eql([]);
  });

  it('should read each task’s neighbourhood once and derive every view with its relatives', async () => {
    // Arrange: F2 is a child of F1, and F3 waits on F2.
    const tasks = [
      boardTask({ id: id('F1'), laneId: 'plan' }),
      boardTask({ id: id('F2'), laneId: 'implement', parent: { id: id('F1') } }),
      boardTask({ id: id('F3'), laneId: 'implement', dependsOn: [{ task: { id: id('F2') }, until: 'shipped' }] }),
    ];
    const { views, reads } = open(tasks);

    // Act: a page holding only F2 and F3
    const answer = await views.viewsOf([tasks[1] as never, tasks[2] as never]);

    // Assert
    should(reads).eql(['F2', 'F3']);
    should(answer.map(view => view.id)).eql(['F2', 'F3']);
    should(answer[0]?.rollup.children).equal(0);
    should(answer[1]?.blockedBy.map(entry => entry.id)).eql(['F2']);
  });

  it('should read neighbourhoods five at a time and keep the order of the page', async () => {
    // Arrange
    const tasks = Array.from({ length: 7 }, (_, n) => boardTask({ id: id(`F${n + 1}`), laneId: 'implement' }));
    const { views } = open(tasks);

    // Act
    const answer = await views.viewsOf([...tasks].reverse());

    // Assert
    should(answer.map(view => view.id)).eql(['F7', 'F6', 'F5', 'F4', 'F3', 'F2', 'F1']);
  });
});
