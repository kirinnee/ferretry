/**
 * Work wiring E4, fix round 1, finding 1 through the service on the real store: a block that names a task is judged by the
 * same named-target, graph read and board-wide section as `depend`, so it finds an existing task and two opposite blocks
 * written at once cannot both land.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import { CardActionRequestSchema, type Task, type TaskId } from '../../../contract/index.ts';
import { type BoardError, BoardService } from '../../../daemon/lib/board/index.ts';
import { KeyedSerial } from '../../../daemon/lib/projects/index.ts';
import { boardTask, world, FakeProjects } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const owner = { kind: 'owner' } as const;
const act = (request: object) => CardActionRequestSchema.parse(request);

const open = async () => {
  const rig = await boardDbRig();
  rigs.push(rig);
  const service = new BoardService(
    world({ store: rig.store as never, projects: new FakeProjects(), serial: new KeyedSerial() }),
  );
  const seed = async (task: Task) => await rig.store.write(task.id as TaskId, async () => ({ task, result: null }));
  await seed(boardTask({ id: 'F1' }));
  await seed(boardTask({ id: 'F2' }));
  return { rig, service };
};

const blockOn = (on: string) => act({ action: 'block', reason: 'needs it', kind: 'build-after', on: { id: on } });

describe('a block that names a task, through the service on SQLite', () => {
  it('should find an existing, unrelated task and write the dependency like depend does', async () => {
    // Arrange
    const { service } = await open();

    // Act
    const response = await service.act('F1', blockOn('F2'), owner);
    const viaDepend = await service
      .act('F2', act({ action: 'depend', task: { id: 'F1' }, until: 'done-after' }), owner)
      .then(
        () => 'written',
        (error: unknown) => (error as BoardError).code,
      );

    // Assert: the block landed, and the opposite wait is the loop the dependency action refuses too
    should(response.card.dependsOn.map(each => [each.task.id, each.until])).eql([['F2', 'build-after']]);
    should(viaDepend).equal('cycle');
  });

  it('should refuse opposite blocks written at once: one lands, one is a cycle', async () => {
    // Arrange
    const { rig, service } = await open();

    // Act
    const results = await Promise.all([
      service.act('F1', blockOn('F2'), owner).then(
        () => 'written',
        (error: unknown) => (error as BoardError).code,
      ),
      service.act('F2', blockOn('F1'), owner).then(
        () => 'written',
        (error: unknown) => (error as BoardError).code,
      ),
    ]);

    // Assert
    should([...results].sort()).eql(['cycle', 'written']);
    const stored = await Promise.all(['F1', 'F2'].map(async id => await rig.store.get(id as TaskId)));
    should(stored.filter(task => (task?.dependsOn.length ?? 0) > 0).length).equal(1);
  });
});
