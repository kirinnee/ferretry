/**
 * Work wiring E14 on the real store and a real file: a quiet window moves a make task built → proven → done and the stored spec
 * text (its own table) survives both writes, because the proof reads the task with its text and writes it back unchanged.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import { type Task, type TaskId, workSpecOf } from '../../../contract/index.ts';
import { actorOf, BoardService, requireValidTask } from '../../../daemon/lib/board/index.ts';
import { ProveService } from '../../../daemon/lib/work/prove-service.ts';
import { FakeLanes, world } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { workTask } from '../../support/work.ts';
import { triage } from '../../unit/work/fixtures.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const SPEC = '## Goal\nship it\n\n## Proven check\nA quiet window of &F2 proves it held.\n';
const APPROVED = { via: 'owner' as const, at: '2026-12-16T12:00:00.000Z', by: 'owner' };

describe('a quiet window proves a make task on the real store', () => {
  it('should move F1 to done with its spec text and approval kept, and finish the watch F2', async () => {
    // Arrange
    const rig = await boardDbRig();
    rigs.push(rig);
    const ports = world({ store: rig.store as never, lanes: new FakeLanes() });
    const service = new BoardService(ports);
    const prove = new ProveService(
      {
        store: ports.store,
        lanes: ports.lanes,
        clock: ports.clock,
        names: ports.names,
        machineId: ports.machineId,
        serial: ports.serial,
        valid: requireValidTask,
        actorOf: caller => actorOf(caller, ports.names),
      },
      service,
    );
    const seed = async (task: Task) => await rig.store.write(task.id as TaskId, async () => ({ task, result: null }));
    const spec = { ...workSpecOf({ version: 1, markdown: SPEC }), approved: APPROVED };
    await seed(workTask({ stage: 'built', triage: triage(), spec }, { id: 'F1' }));
    await seed(
      workTask({ kind: 'watch', stage: 'work', triage: triage({ kind: 'watch' }) }, { id: 'F2', parent: { id: 'F1' } }),
    );

    // Act
    const answer = await prove.windowEnded('F2' as TaskId, {
      state: 'passed-quiet',
      canProve: true,
      checks: 80,
      expected: 100,
    });

    // Assert
    should(answer).containEql({ watch: 'done', proof: 'proven', proved: 'F1' });
    const made = await rig.store.get('F1' as TaskId);
    should(made?.work?.stage).equal('done');
    should(made?.work?.spec?.markdown).equal(SPEC);
    should(made?.work?.spec?.approved).deepEqual(APPROVED);
    should(made?.work?.milestones?.provenAt).be.a.String();
    should((await rig.store.get('F2' as TaskId))?.work?.stage).equal('done');
    const again = await prove.windowEnded('F2' as TaskId, {
      state: 'passed-quiet',
      canProve: true,
      checks: 80,
      expected: 100,
    });
    should(again).containEql({ watch: 'already-done', proof: 'already' });
  });
});
