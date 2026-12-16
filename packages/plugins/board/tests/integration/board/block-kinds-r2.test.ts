/**
 * Work wiring E4, fix round 2, through the service on the real store: a loop through closed tasks is refused, a satisfied wait
 * on an archived task reads the same in every view, a typed unblock never deletes a wait the merge gate still derives, and a
 * proof-less finished build does not free a proven-after block.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import { CardActionRequestSchema, type BoardDependency, type Task, type TaskId } from '../../../contract/index.ts';
import { BoardService } from '../../../daemon/lib/board/index.ts';
import { KeyedSerial } from '../../../daemon/lib/lanes/index.ts';
import { boardTask, FakeLanes, world } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { workTask } from '../../support/work.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const owner = { kind: 'owner' } as const;
const act = (request: object) => CardActionRequestSchema.parse(request);
const BUILT = { builtAt: '2026-10-30T09:00:00.000Z' } as const;
const dep = (id: string, until: string): BoardDependency => ({ task: { id }, until }) as BoardDependency;
const code = async (write: Promise<unknown>): Promise<string> =>
  await write.then(
    () => 'written',
    (error: unknown) => (error as { code?: string }).code ?? String(error),
  );

const open = async () => {
  const rig = await boardDbRig();
  rigs.push(rig);
  const service = new BoardService(
    world({ store: rig.store as never, lanes: new FakeLanes(), serial: new KeyedSerial() }),
  );
  const seed = async (task: Task) => await rig.store.write(task.id as TaskId, async () => ({ task, result: null }));
  const archive = async (id: string) => {
    const done = await rig.db.mutate({
      request: { caller: 'self', requestId: `archive:${id}`, digest: `archive:${id}`, result: 'null' },
      statements: [{ sql: 'UPDATE tasks SET archived_at = ? WHERE id = ?', params: ['2026-11-01T00:00:00.000Z', id] }],
    });
    should(done.ok).be.true();
  };
  return { rig, service, seed, archive };
};

describe('a block that closes a loop through closed tasks', () => {
  it('should be refused as a cycle: F2 → F3 → F4 → F1 are stored, F1 → F2 would close them', async () => {
    // Arrange: F1 and F2 are open, F3 and F4 are done (the open board holds neither)
    const { service, seed } = await open();
    await seed(workTask({ stage: 'work' }, { id: 'F1' }));
    await seed(workTask({ stage: 'work' }, { id: 'F2', dependsOn: [dep('F3', 'legal-review')] }));
    await seed(workTask({ stage: 'done' }, { id: 'F3', dependsOn: [dep('F4', 'legal-review')] }));
    await seed(workTask({ stage: 'done' }, { id: 'F4', dependsOn: [dep('F1', 'legal-review')] }));

    // Act
    const result = await code(
      service.act('F1', act({ action: 'block', reason: 'x', kind: 'build-after', on: { id: 'F2' } }), owner),
    );

    // Assert
    should(result).equal('cycle');
  });
});

describe('a satisfied wait on a task that is then archived', () => {
  it('should read the same in the All view, the Open view and the point read: not blocked, not dangling', async () => {
    // Arrange: F3 waits for F2 to be done; F2 is done
    const { service, seed, archive } = await open();
    await seed(workTask({ stage: 'done' }, { id: 'F2' }));
    await seed(workTask({ stage: 'work' }, { id: 'F3', dependsOn: [dep('F2', 'done-after')] }));
    await archive('F2');

    // Act
    const all = await service.board({ state: 'all', limit: 50 } as never);
    const opened = await service.board({ state: 'open', limit: 50 } as never);
    const point = await service.card('F3' as TaskId);

    // Assert: the archived target stays out of the list but resolves for the derivation
    const view = (cards: readonly { id: string }[]) =>
      cards.find(card => card.id === 'F3') as Task & {
        blockedBy: unknown[];
        badges: string[];
      };
    should(all.cards.map(card => card.id)).not.containEql('F2');
    for (const found of [view(all.cards), view(opened.cards), point.card as never as ReturnType<typeof view>]) {
      should(found.blockedBy).eql([]);
      should(found.badges).not.containEql('dangling');
      should(found.badges).not.containEql('blocked');
    }
  });
});

describe('a typed unblock of a wait a file claim wrote', () => {
  it('should be refused before any delete, name undepend, and leave the wait in the store and the merge gate', async () => {
    // Arrange: F2 claims x.ts first; F3 links PR 42 and claims x.ts, so the daemon writes F3's wait on F2
    const { service, seed, rig } = await open();
    await seed(boardTask({ id: 'F2' }));
    await seed(boardTask({ id: 'F3' }));
    await service.act('F2', act({ action: 'file', path: 'x.ts' }), owner);
    await service.act('F3', act({ action: 'link', pr: 'https://github.com/o/r/pull/42' }), owner);
    await service.act('F3', act({ action: 'file', path: 'x.ts' }), owner);
    const before = await service.mergeGate('https://github.com/o/r/pull/42');
    should(before.waits.map(wait => [wait.card.id, wait.on.id])).eql([['F3', 'F2']]);

    // Act
    const refusal = await service
      .act('F3', act({ action: 'unblock', kind: 'build-after', on: { id: 'F2' } }), owner)
      .then(
        () => undefined,
        (error: unknown) => error as Error,
      );

    // Assert
    should(refusal?.message).containEql('undepend');
    should((await rig.store.get('F3' as TaskId))?.dependsOn.map(each => each.task.id)).eql(['F2']);
    const after = await service.mergeGate('https://github.com/o/r/pull/42');
    should(after.waits.map(wait => [wait.card.id, wait.on.id])).eql([['F3', 'F2']]);
  });
});

describe('proven-after through the service', () => {
  it('should hold on a build that finished with no recorded proof and free on one with a proof', async () => {
    // Arrange
    const { service, seed } = await open();
    await seed(workTask({ stage: 'done', milestones: BUILT }, { id: 'F2' }));
    await seed(workTask({ stage: 'done', milestones: { ...BUILT, provenAt: BUILT.builtAt } }, { id: 'F3' }));
    await seed(boardTask({ id: 'F1' }));

    // Act
    const unproven = await service.act(
      'F1',
      act({ action: 'block', reason: 'x', kind: 'proven-after', on: { id: 'F2' } }),
      owner,
    );
    const proven = await service.act(
      'F1',
      act({ action: 'block', reason: 'x', kind: 'proven-after', on: { id: 'F3' } }),
      owner,
    );

    // Assert
    should(unproven.card.blockedBy.map(ref => ref.id)).eql(['F2']);
    should(proven.card.blockedBy.map(ref => ref.id)).eql(['F2']);
  });
});

describe('a block whose target can no longer produce its event, through the service on SQLite (round 2, 6)', () => {
  it('should show a stored build-after on a done act as blocked AND dangling, in the All view and the point read', async () => {
    // Arrange: stored by an older write (the wait exists; the target finished without ever being built)
    const { service, seed } = await open();
    await seed(workTask({ kind: 'act', stage: 'done' }, { id: 'F2' }));
    await seed(workTask({ stage: 'work' }, { id: 'F1', dependsOn: [dep('F2', 'build-after')] }));

    // Act
    const all = await service.board({ state: 'all', limit: 50 } as never);
    const point = await service.card('F1' as TaskId);

    // Assert
    const badges = (all.cards.find(card => card.id === 'F1') as unknown as { badges: string[] }).badges;
    should(badges).containEql('dangling');
    should(point.card.blockedBy.map(ref => ref.id)).eql(['F2']);
    should((point.card as unknown as { badges: string[] }).badges).containEql('dangling');
  });

  it('should refuse a block for an event the target can never produce, naming why, and store nothing', async () => {
    // Arrange
    const { service, seed, rig } = await open();
    await seed(workTask({ kind: 'act', stage: 'work' }, { id: 'F2' }));
    await seed(workTask({ kind: 'find-out', stage: 'work' }, { id: 'F3' }));
    await seed(boardTask({ id: 'F1' }));

    // Act
    const refusals = await Promise.all(
      [
        ['build-after', 'F2'],
        ['proven-after', 'F3'],
      ].map(
        async ([kind, on]) =>
          await service.act('F1', act({ action: 'block', reason: 'x', kind, on: { id: on as string } }), owner).then(
            () => undefined,
            (error: unknown) => (error as Error).message,
          ),
      ),
    );

    // Assert
    should(refusals[0]).containEql('is an act: it will never be built');
    should(refusals[1]).containEql('is a find-out: it will never be proven');
    should((await rig.store.get('F1' as TaskId))?.dependsOn).eql([]);
  });
});
