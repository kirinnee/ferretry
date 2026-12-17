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

/** `ticking`: every write is a second later than the last, so claims have an order (the default clock stands still). */
const open = async (ticking = false) => {
  const rig = await boardDbRig();
  rigs.push(rig);
  let tick = Date.parse('2026-12-01T00:00:00.000Z');
  const service = new BoardService(
    world({
      store: rig.store as never,
      lanes: new FakeLanes(),
      serial: new KeyedSerial(),
      ...(ticking
        ? {
            clock: {
              now: () => {
                tick += 1000;
                return new Date(tick).toISOString();
              },
            },
          }
        : {}),
    }),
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

describe('a typed unblock of a wait a person swapped from a claim wait (round 3)', () => {
  it('should record the same released fact undepend records: the row, the gate and undepend all agree', async () => {
    // Arrange: the claim wait F3 → F2 (shipped), then a person swaps it to released (the allowed older swap)
    const { service, seed, rig } = await open();
    await seed(boardTask({ id: 'F2' }));
    await seed(boardTask({ id: 'F3' }));
    await service.act('F2', act({ action: 'file', path: 'x.ts' }), owner);
    await service.act('F3', act({ action: 'link', pr: 'https://github.com/o/r/pull/42' }), owner);
    await service.act('F3', act({ action: 'file', path: 'x.ts' }), owner);
    await service.act('F3', act({ action: 'depend', task: { id: 'F2' }, until: 'released' }), owner);
    const gate = async () =>
      (await service.mergeGate('https://github.com/o/r/pull/42')).waits.map(wait => [wait.card.id, wait.on.id]);
    should(await gate()).containEql(['F3', 'F2']);

    // Act
    await service.act('F3', act({ action: 'unblock', kind: 'release-after', on: { id: 'F2' } }), owner);

    // Assert: the row is gone, the board says nothing waits, and the gate agrees (the waiver is recorded)
    should((await rig.store.get('F3' as TaskId))?.dependsOn).eql([]);
    should((await service.card('F3' as TaskId)).card.blockedBy).eql([]);
    should(await gate()).eql([]);
    should((await rig.store.get('F3' as TaskId))?.facts?.released).eql([{ id: 'F2' }]);
    // and undepend still has nothing to take out, as after any waiver
    should(await code(service.act('F3', act({ action: 'undepend', task: { id: 'F2' }, reason: 'x' }), owner))).equal(
      'invalid',
    );
  });

  it('should waive a typed wait the person wrote on a card that also claims the file, the same way', async () => {
    // Arrange: F3 waits on F2 by a person's build-after (no claim wait), and both claim x.ts with F3's PR linked
    const { service, seed, rig } = await open();
    await seed(boardTask({ id: 'F2' }));
    await seed(boardTask({ id: 'F3' }));
    await service.act('F2', act({ action: 'file', path: 'x.ts' }), owner);
    await service.act('F3', act({ action: 'link', pr: 'https://github.com/o/r/pull/42' }), owner);
    await service.act('F3', act({ action: 'file', path: 'x.ts' }), owner);
    await service.act('F3', act({ action: 'depend', task: { id: 'F2' }, until: 'released' }), owner);
    await service.act('F3', act({ action: 'unblock', kind: 'release-after', on: { id: 'F2' } }), owner);

    // Assert
    should((await rig.store.get('F3' as TaskId))?.dependsOn).eql([]);
    should((await service.mergeGate('https://github.com/o/r/pull/42')).waits).eql([]);
  });
});

describe('a typed unblock never waives a clash that was not there to waive (round 4)', () => {
  const PR = 'https://github.com/o/r/pull/42';
  const gate = async (service: BoardService) =>
    (await service.mergeGate(PR)).waits.map(wait => [wait.card.id, wait.on.id]);
  const claimBoth = async (service: BoardService) => {
    await service.act('F2', act({ action: 'file', path: 'x.ts' }), owner);
    await service.act('F3', act({ action: 'link', pr: PR }), owner);
    await service.act('F3', act({ action: 'file', path: 'x.ts' }), owner);
  };

  it('should hold the gate when a legal-review wait was freed BEFORE any claim, and the claims clash later', async () => {
    // Arrange: F3 waits on F2 for a legal review, and it is signed off
    const { service, seed } = await open();
    await seed(boardTask({ id: 'F2' }));
    await seed(boardTask({ id: 'F3' }));
    await service.act(
      'F3',
      act({ action: 'block', reason: 'legal ok?', kind: 'legal-review', on: { id: 'F2' } }),
      owner,
    );
    await service.act('F3', act({ action: 'unblock', kind: 'legal-review', on: { id: 'F2' } }), owner);

    // Act: only now do the two tasks claim the same file
    await claimBoth(service);

    // Assert: the clash order holds F3 behind F2, and the board says so
    should(await gate(service)).eql([['F3', 'F2']]);
    should((await service.card('F3' as TaskId)).card.blockedBy.map(ref => ref.id)).eql(['F2']);
  });

  it('should hold the gate when a build-after wait was freed before any claim clashed', async () => {
    // Arrange: a ship wait, freed while neither task claims anything
    const { service, seed, rig } = await open();
    await seed(boardTask({ id: 'F2' }));
    await seed(boardTask({ id: 'F3' }));
    await service.act('F3', act({ action: 'block', reason: 'after', kind: 'build-after', on: { id: 'F2' } }), owner);
    await service.act('F3', act({ action: 'unblock', kind: 'build-after', on: { id: 'F2' } }), owner);

    // Act
    await claimBoth(service);

    // Assert
    should((await rig.store.get('F3' as TaskId))?.facts?.released).eql([]);
    should(await gate(service)).eql([['F3', 'F2']]);
  });

  it('should still hold the gate when a decision wait on the task is freed after the claims clash', async () => {
    // Arrange: a person's decision wait on F2, then the two tasks clash (the gate derives the clash order itself)
    const { service, seed, rig } = await open();
    await seed(boardTask({ id: 'F2' }));
    await seed(boardTask({ id: 'F3' }));
    await service.act('F3', act({ action: 'block', reason: 'pick', kind: 'decision', on: { id: 'F2' } }), owner);
    await claimBoth(service);
    should(await gate(service)).containEql(['F3', 'F2']);

    // Act
    await service.act('F3', act({ action: 'unblock', kind: 'decision', on: { id: 'F2' } }), owner);

    // Assert: a decision says nothing about the file clash, and the freed wait is back as the claim wait
    should((await rig.store.get('F3' as TaskId))?.facts?.released).eql([]);
    should(await gate(service)).eql([['F3', 'F2']]);
    should((await rig.store.get('F3' as TaskId))?.dependsOn.map(each => [each.task.id, each.until])).eql([
      ['F2', 'shipped'],
    ]);
    should((await service.card('F3' as TaskId)).card.blockedBy.map(ref => ref.id)).eql(['F2']);
    // ... so the documented waiver finds it, and the gate lets go
    await service.act('F3', act({ action: 'undepend', task: { id: 'F2' }, reason: 'go' }), owner);
    should(await gate(service)).eql([]);
  });

  it('should waive the clash when a ship wait is freed while the claims clash (the person swapped it on purpose)', async () => {
    // Arrange
    const { service, seed, rig } = await open();
    await seed(boardTask({ id: 'F2' }));
    await seed(boardTask({ id: 'F3' }));
    await claimBoth(service);
    await service.act('F3', act({ action: 'depend', task: { id: 'F2' }, until: 'released' }), owner);

    // Act
    await service.act('F3', act({ action: 'unblock', kind: 'release-after', on: { id: 'F2' } }), owner);

    // Assert
    should((await rig.store.get('F3' as TaskId))?.facts?.released).eql([{ id: 'F2' }]);
    should(await gate(service)).eql([]);
  });
});

// 3487 round 5: every wait the gate holds is a stored row, whatever write ended it (the one invariant).
describe('a wait the gate holds stays a stored row through every write (round 5)', () => {
  const PR41 = 'https://github.com/o/r/pull/41';
  const PR42 = 'https://github.com/o/r/pull/42';
  const gate = async (service: BoardService) =>
    (await service.mergeGate(PR42)).waits.map(wait => [wait.card.id, wait.on.id]);
  const helperClash = async (service: BoardService, seed: (task: Task) => Promise<unknown>) => {
    await seed(boardTask({ id: 'F1' }));
    await seed(boardTask({ id: 'F2', parent: { id: 'F1' } }));
    await seed(boardTask({ id: 'F3' }));
    await service.act('F1', act({ action: 'link', pr: PR41 }), owner);
    await service.act('F2', act({ action: 'file', path: 'x.ts' }), owner);
    await service.act('F3', act({ action: 'link', pr: PR42 }), owner);
    await service.act('F3', act({ action: 'file', path: 'x.ts' }), owner);
  };

  it('should keep the row, blockedBy and the gate in step when the clash is a helper of the target and a person swaps the wait', async () => {
    // Arrange: F3 waits on F1 (shipped) because F1's helper F2 holds x.ts first; a person swaps it to released
    const { service, seed, rig } = await open();
    await helperClash(service, seed);
    should(await gate(service)).eql([['F3', 'F1']]);
    await service.act('F3', act({ action: 'depend', task: { id: 'F1' }, until: 'released' }), owner);

    // Act: the typed unblock of that wait, read against the board the gate reads (the helper is in it)
    await service.act('F3', act({ action: 'unblock', kind: 'release-after', on: { id: 'F1' } }), owner);

    // Assert: it waived the clash like undepend, so the row, the board and the gate all say nothing waits
    should((await rig.store.get('F3' as TaskId))?.facts?.released).eql([{ id: 'F1' }]);
    should((await rig.store.get('F3' as TaskId))?.dependsOn).eql([]);
    should((await service.card('F3' as TaskId)).card.blockedBy).eql([]);
    should(await gate(service)).eql([]);
  });

  it('should write the claim wait back when a person wait freed first and the helper holds the clash', async () => {
    // Arrange: a decision wait on F1, then the clash comes through F1's helper
    const { service, seed, rig } = await open();
    await seed(boardTask({ id: 'F1' }));
    await seed(boardTask({ id: 'F2', parent: { id: 'F1' } }));
    await seed(boardTask({ id: 'F3' }));
    await service.act('F1', act({ action: 'link', pr: PR41 }), owner);
    await service.act('F3', act({ action: 'block', reason: 'pick', kind: 'decision', on: { id: 'F1' } }), owner);
    await service.act('F2', act({ action: 'file', path: 'x.ts' }), owner);
    await service.act('F3', act({ action: 'link', pr: PR42 }), owner);
    await service.act('F3', act({ action: 'file', path: 'x.ts' }), owner);

    // Act
    await service.act('F3', act({ action: 'unblock', kind: 'decision', on: { id: 'F1' } }), owner);

    // Assert
    should((await rig.store.get('F3' as TaskId))?.dependsOn.map(each => [each.task.id, each.until])).eql([
      ['F1', 'shipped'],
    ]);
    should((await service.card('F3' as TaskId)).card.blockedBy.map(ref => ref.id)).eql(['F1']);
    should(await gate(service)).eql([['F3', 'F1']]);
    should(await code(service.act('F3', act({ action: 'undepend', task: { id: 'F1' }, reason: 'go' }), owner))).equal(
      'written',
    );
    should(await gate(service)).eql([]);
  });

  it('should queue the task that claimed LATER behind a helper that claimed earlier, whoever wrote last (the helper claims after)', async () => {
    // Arrange: F3 claims x.ts first; F2 (F1's helper) claims it second, so F1's PR waits on F3's
    const { service, seed, rig } = await open(true);
    await seed(boardTask({ id: 'F1' }));
    await seed(boardTask({ id: 'F2', parent: { id: 'F1' } }));
    await seed(boardTask({ id: 'F3' }));
    await service.act('F1', act({ action: 'link', pr: PR41 }), owner);
    await service.act('F3', act({ action: 'link', pr: PR42 }), owner);
    await service.act('F3', act({ action: 'file', path: 'x.ts' }), owner);

    // Act
    await service.act('F2', act({ action: 'file', path: 'x.ts' }), owner);

    // Assert: F2 (which ships in F1's PR) waits on F3, and F3 holds nothing
    should((await rig.store.get('F2' as TaskId))?.dependsOn.map(each => each.task.id)).eql(['F3']);
    should((await service.mergeGate(PR41)).waits.map(wait => [wait.card.id, wait.on.id])).eql([['F2', 'F3']]);
    should(await gate(service)).eql([]);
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
