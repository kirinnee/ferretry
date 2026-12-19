/**
 * An archived board is read-only to a PERSON or a ferret; the daemon's settler still runs on every write (3492 holistic 1) but
 * leaves an ARCHIVED card itself alone until unarchive (Projects, `isArchivedBoard`). A write on an unarchived project must
 * never answer 403 about another project, and an archive must never stop the queue from settling once the board is open again.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { PrLinkSchema, type Task, type TaskId } from '../../../contract/index.ts';
import { BoardService } from '../../../daemon/lib/board/index.ts';
import { boardTask, MemoryBoardStore, NOW, OTHER_PROJECT, PROJECT, world } from './support.ts';

const EARLY = '2026-01-01T00:00:00.000Z';
const LATE = '2026-06-01T00:00:00.000Z';
const owner = { kind: 'owner' } as const;
const pr = (number: number) =>
  PrLinkSchema.parse({
    url: `https://github.com/o/r/pull/${String(number)}`,
    number,
    repo: 'o/r',
    state: 'open',
    draft: false,
    checks: 'passing',
    mergedAt: null,
    mergeSha: null,
    releasedIn: null,
    polledAt: NOW,
  });
const linking = (number: number): Pick<Task, 'links'> => ({
  links: { prs: [pr(number)], branch: null, commits: [], docs: [] },
});
const depsOf = (store: MemoryBoardStore, id: string): readonly string[] | undefined =>
  store.cards.get(id as TaskId)?.dependsOn.map(each => each.task.id);

describe('the clash settler on an archived project', () => {
  it('should leave the archived claimant for the unarchive when a write on another project moves its queue, and answer ok to that write (probe)', async () => {
    // Arrange: F1 and F3 (project P) claim x.ts, F1 first and waiting on F5 (project Q), which waits on F3: F3 -> F1 would close a loop
    let archived = false;
    const store = new MemoryBoardStore([
      boardTask({
        id: 'F1',
        ...linking(41),
        files: ['x.ts'],
        createdAt: EARLY,
        laneId: 'implement',
        dependsOn: [{ task: { id: 'F5' }, until: 'shipped' }],
      }),
      boardTask({ id: 'F3', ...linking(42), files: ['x.ts'], createdAt: LATE, laneId: 'implement' }),
      boardTask({ id: 'F7', projectId: OTHER_PROJECT, createdAt: EARLY }),
      boardTask({
        id: 'F5',
        projectId: OTHER_PROJECT,
        createdAt: EARLY,
        dependsOn: [{ task: { id: 'F3' }, until: 'shipped' }],
      }),
    ]);
    const service = new BoardService(
      world({ store, archived: async projectId => (archived && projectId === PROJECT ? 'old-site' : undefined) }),
    );
    await service.settleAfterWrite();
    should(depsOf(store, 'F3')).eql([]);
    archived = true;

    // Act: Q (not archived) lets go of F3, so F3 must queue behind F1; then another Q write after it
    await service.act('F5', { action: 'undepend', task: { id: 'F3' }, reason: 'not needed' } as never, owner);
    await service.act('F7', { action: 'depend', task: { id: 'F5' }, until: 'shipped' } as never, owner);

    // Assert: both answered ok and the Q writes landed; F3 (archived) got no wait yet
    should(depsOf(store, 'F5')).eql([]);
    should(depsOf(store, 'F7')).eql(['F5']);
    should(depsOf(store, 'F3')).eql([]);

    // The unarchive lets the queue catch up: F3 now waits on F1
    archived = false;
    await service.settleAfterWrite();
    should(depsOf(store, 'F3')).eql(['F1']);
  });

  it('should leave the archived claimant’s claim wait for the unarchive (a scan that needs a RETIRE) and answer ok to a write on another project', async () => {
    // Arrange: F3 queued behind F1 for x.ts (both in P, settled while P was open); P is archived, F1 having let go of x.ts before the queue caught up
    let archived = false;
    const store = new MemoryBoardStore([
      boardTask({ id: 'F1', ...linking(41), files: ['x.ts'], createdAt: EARLY, laneId: 'implement' }),
      boardTask({ id: 'F3', ...linking(42), files: ['x.ts'], createdAt: LATE, laneId: 'implement' }),
      boardTask({ id: 'F5', projectId: OTHER_PROJECT, createdAt: EARLY }),
      boardTask({ id: 'F7', projectId: OTHER_PROJECT, createdAt: EARLY }),
    ]);
    const service = new BoardService(
      world({ store, archived: async projectId => (archived && projectId === PROJECT ? 'old-site' : undefined) }),
    );
    await service.settleAfterWrite();
    should(depsOf(store, 'F3')).eql(['F1']);
    archived = true;
    store.cards.set('F1' as TaskId, { ...(store.cards.get('F1' as TaskId) as Task), files: ['y.ts'] });

    // Act: an unrelated write on Q moves the queue, so the settle reaches the archived F3
    await service.act('F7', { action: 'depend', task: { id: 'F5' }, until: 'shipped' } as never, owner);

    // Assert: the Q write answered ok and the archived task was left as it was
    should(depsOf(store, 'F7')).eql(['F5']);
    should(depsOf(store, 'F3')).eql(['F1']);

    // The unarchive lets the settle take the wait out, as the daemon (a retirement, not a waiver)
    archived = false;
    await service.settleAfterWrite();
    should(depsOf(store, 'F3')).eql([]);
    should(store.cards.get('F3' as TaskId)?.history.at(-1)).match({ type: 'undepended', actor: { kind: 'daemon' } });
  });

  it('should still refuse a person’s move on the archived project, with no write', async () => {
    const store = new MemoryBoardStore([boardTask({ id: 'F3', laneId: 'implement' })]);
    const service = new BoardService(world({ store, archived: async () => 'old-site' }));

    const error = await service.act('F3', { action: 'move', to: 'review', reason: 'ready' } as never, owner).then(
      () => undefined,
      (caught: unknown) => caught as Error,
    );

    should(error?.message).match(/old-site is archived/u);
    should(store.cards.get('F3' as TaskId)?.laneId).equal('implement');
  });
});
