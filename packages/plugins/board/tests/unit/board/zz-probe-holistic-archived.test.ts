/**
 * HOLISTIC PROBE (3492): fix 6 moved `refuseArchived` into BoardService.write, the ONE write every caller uses, including
 * the clash settler's daemon writes. A write in an UNARCHIVED project that makes an archived project's claim queue move
 * now commits, then throws 403 from the settle, and the settle stops at the archived task for every later write.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { PrLinkSchema, type Task } from '../../../contract/index.ts';
import { BoardService } from '../../../daemon/lib/board/index.ts';
import { boardTask, MemoryBoardStore, NOW, OTHER_PROJECT, PROJECT, world } from './support.ts';

const EARLY = '2026-01-01T00:00:00.000Z';
const LATE = '2026-06-01T00:00:00.000Z';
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
const owner = { kind: 'owner' } as const;

describe('probe: archived refusal inside the clash settle', () => {
  it('a write on ANOTHER project fails after it committed, and the archived queue wedges every later settle', async () => {
    let archived = false;
    const store = new MemoryBoardStore([
      // P (PROJECT): F1 claimed x.ts first and waits on F5 (in Q); F3 claims x.ts later.
      boardTask({
        id: 'F1',
        ...linking(41),
        files: ['x.ts'],
        createdAt: EARLY,
        laneId: 'implement',
        dependsOn: [{ task: { id: 'F5' }, until: 'shipped' }],
      }),
      boardTask({ id: 'F3', ...linking(42), files: ['x.ts'], createdAt: LATE, laneId: 'implement' }),
      // Q (OTHER_PROJECT): F5, which waits on F3, so F3 -> F1 would close F3 -> F1 -> F5 -> F3 (no claim wait yet).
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
    // The queue settles while P is open: F3 -> F1 would close a loop, so F3 gets a note and no wait.
    await service.settleAfterWrite();
    should(store.cards.get('F3')?.dependsOn.map(each => each.task.id)).eql([]);

    // The owner archives P. Then, on Q (not archived), F5 lets go of F3: F3 must now queue behind F1 (a settle write on P).
    archived = true;
    const outcome = await service
      .act('F5', { action: 'undepend', task: { id: 'F3' }, reason: 'not needed' } as never, owner)
      .then(
        () => 'ok',
        (error: unknown) => `refused: ${String((error as Error).message)}`,
      );
    console.log('undepend on Q answered:', outcome);
    console.log('F5 deps after (committed?):', JSON.stringify(store.cards.get('F5')?.dependsOn.map(d => d.task.id)));
    console.log('F3 deps after:', JSON.stringify(store.cards.get('F3')?.dependsOn.map(d => d.task.id)));
    // The wedge: a later, unrelated note+claim on Q (a queue-moving write) is refused too, after it committed.
    const later = await service
      .act('F7', { action: 'depend', task: { id: 'F5' }, until: 'shipped' } as never, owner)
      .then(
        () => 'ok',
        (error: unknown) => `refused: ${String((error as Error).message)}`,
      );
    console.log(
      'later Q depend answered:',
      later,
      JSON.stringify(store.cards.get('F7')?.dependsOn.map(d => d.task.id)),
    );
    // Expected (base behaviour): the Q write answers ok.
    should(outcome).equal('ok');
  });
});
