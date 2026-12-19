/**
 * Work wiring E15, on the real store and a real file: a Work task is stored under its Work lane (`doing`, `done`, ...),
 * which no project's lane set names, so a lane page has to read those lanes too. A task that was never marked stays on
 * its old lane's page.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import { FindQuerySchema, type Task, type TaskId } from '../../../contract/index.ts';
import { BoardError, BoardService, FindViews } from '../../../daemon/lib/board/index.ts';
import { FindReader } from '../../../daemon/find/index.ts';
import { FakeLanes, PROJECT, world } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { workTask } from '../../support/work.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const open = async () => {
  const rig = await boardDbRig();
  rigs.push(rig);
  const ports = world({ store: rig.store as never, lanes: new FakeLanes() });
  const service = new BoardService(ports);
  const views = new FindViews({ ...ports, store: rig.store }, async projects => await service.laneSetsFor(projects));
  const find = new FindReader({
    store: rig.store,
    laneSetOf: async project => (await service.laneSetsFor([project])).get(project) ?? null,
    viewsOf: async tasks => await views.viewsOf(tasks),
  });
  const seed = async (task: Task) => await rig.store.write(task.id as TaskId, async () => ({ task, result: null }));
  return { find, seed };
};

const lane = (name: string) => FindQuerySchema.parse({ project: PROJECT, lane: name, state: 'all' });

describe('a Work lane page', () => {
  it('should hold the Work tasks of that stage, each wearing the lane the page was read by', async () => {
    // Arrange
    const { find, seed } = await open();
    await seed(workTask({ stage: 'work' }, { id: 'F1', owner: 'lead' }));
    await seed(workTask({ stage: 'spec' }, { id: 'F2', owner: 'lead' }));
    await seed(workTask({ stage: 'done' }, { id: 'F3', owner: 'lead' }));

    // Act
    const spec = await find.page(lane('spec'));
    const done = await find.page(lane('done'));

    // Assert
    should(spec.tasks.map(task => task.id)).eql(['F2']);
    should(spec.tasks[0]?.lane).equal('spec');
    should(spec.category).equal('active');
    should(done.tasks.map(task => task.id)).eql(['F3']);
    should(done.category).equal('closed');
  });

  it("should still refuse a lane that is neither the lane set's nor a Work lane", async () => {
    // Arrange
    const { find } = await open();

    // Act
    const refused = await find.page(lane('sideways')).catch((e: unknown) => e);

    // Assert
    should(refused).be.instanceOf(BoardError);
    should((refused as BoardError).code).equal('not-found');
  });
});
