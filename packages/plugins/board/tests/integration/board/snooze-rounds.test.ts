/** A task whose review rounds run is not put to sleep under the ferrets working on it; stopped, it may be. */
import { afterEach, expect, test } from 'bun:test';
import { CardActionRequestSchema, type TaskId } from '../../../contract/index.ts';
import { BoardService, BoardUnavailableError } from '../../../daemon/lib/board/index.ts';
import { KeyedSerial } from '../../../daemon/lib/projects/index.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { boardTask, FakeProjects, world } from '../../support/board.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

test('a snooze waits for the rounds to be stopped, and is kept by the store', async () => {
  const rig = await boardDbRig();
  rigs.push(rig);
  let running = true;
  const service = new BoardService({
    ...world({ store: rig.store as never, projects: new FakeProjects(), serial: new KeyedSerial() }),
    roundsRun: async () => running,
  });
  await rig.store.write('F1' as TaskId, async () => ({ task: boardTask({ id: 'F1' }), result: null }));
  const snooze = CardActionRequestSchema.parse({
    action: 'snooze',
    ends: [{ kind: 'release' }],
    why: 'after the move',
  });
  const refused = await service.act('F1', snooze, { kind: 'owner' }).then(
    () => 'let through',
    (error: unknown) => (error instanceof BoardUnavailableError ? error.detail : (error as Error).message),
  );
  expect(refused).toContain('fy round stop &F1');
  running = false;
  await service.act('F1', snooze, { kind: 'owner' });
  expect((await rig.store.get('F1' as TaskId))?.work.snooze?.why).toBe('after the move');
});
