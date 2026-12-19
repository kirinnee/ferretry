import { describe, it } from 'bun:test';
import should from 'should';
import { BoardError, BoardService, type TaskMoveInput } from '../../../daemon/lib/board/index.ts';
import { boardTask, MemoryBoardStore, world } from './support.ts';

/**
 * `card.moving` is asked at the board service's ONE write, so every path that changes a task's lane — an owner's
 * act, a daemon trigger (the watcher, a release), a gate answer, a refile, the sweep — is asked, not only the route's
 * move; and `board.task-moved` is told once the move landed.
 */
const setup = (verdict: (input: TaskMoveInput) => { allow: true } | { allow: false; reason: string }) => {
  const store = new MemoryBoardStore([boardTask({ laneId: 'implement' })]);
  const asked: TaskMoveInput[] = [];
  const moved: Omit<TaskMoveInput, 'by'>[] = [];
  const service = new BoardService(
    world({
      store,
      moving: async input => {
        asked.push(input);
        return verdict(input);
      },
      moved: input => {
        moved.push(input);
      },
    }),
  );
  return { store, asked, moved, service };
};

describe('card.moving at the one write of a card', () => {
  it('should ask it of a daemon trigger’s move, and leave the card where it is on a no', async () => {
    const { store, asked, moved, service } = setup(() => ({ allow: false, reason: 'frozen for the release' }));

    await service.trigger('F1', 'pr.opened', { ferret: 'child', reason: 'PR #930 opened' }).then(
      () => should.fail(undefined, undefined, 'a refused move was written'),
      (error: unknown) => should(error).be.instanceOf(BoardError).and.match({ code: 'forbidden' }),
    );

    should(asked).match([{ card: 'F1', from: 'implement', to: 'review', by: { kind: 'daemon' } }]);
    should(store.cards.get('F1')?.laneId).equal('implement');
    should(moved).be.empty();
  });

  it('should ask it of the owner’s move and tell board.task-moved once the move landed', async () => {
    const { asked, moved, service } = setup(() => ({ allow: true }));

    await service.act('F1', { action: 'move', to: 'review', reason: 'ready' }, { kind: 'owner' });

    should(asked).match([{ from: 'implement', to: 'review', by: { kind: 'owner' } }]);
    should(moved).eql([{ card: 'F1', from: 'implement', to: 'review' }]);
  });

  it('should not ask it of a write that leaves the lane alone', async () => {
    const { asked, moved, service } = setup(() => ({ allow: false, reason: 'no' }));

    await service.act('F1', { action: 'note', text: 'still going' }, { kind: 'owner' });

    should(asked).be.empty();
    should(moved).be.empty();
  });
});

describe('an answer to a `card` entry that is not a gate’s', () => {
  it('should be refused, so Asks keeps the ask open, never reported applied with no card moved', async () => {
    const { boot } = await import('../../integration/daemon/harness.ts');
    const world_ = await boot();
    const raised = await world_.asks.view('board').raise(
      {
        kind: 'yesno',
        title: 'Something else',
        why: 'for the test',
        about: { kind: 'task', ref: 'F1' },
        from: 'f1',
        raisedBy: 'daemon',
      },
      { requestId: 'board.not-a-gate', raiseKey: 'not-a-gate' },
    );

    const outcome = await world_.asks.sources.get('board')?.apply?.({
      answerId: 'an_000000000000000000000077' as never,
      ask: raised,
      by: 'host',
      answer: { effect: 'choose', choice: 'Yes' },
      at: '2026-11-07T09:00:00.000Z' as never,
      raiseKey: 'board.not-a-gate',
    });

    should(outcome).match({ refused: /not a task’s gate/u });
  });
});

describe('a move that cannot be announced or no longer matches what an answer expected', () => {
  it('should keep the move and warn when board.task-moved throws', async () => {
    const store = new MemoryBoardStore([boardTask({ laneId: 'implement' })]);
    const ports = world({
      store,
      moved: () => {
        throw new Error('the listener is gone');
      },
    });
    const service = new BoardService(ports);

    await service.act('F1', { action: 'move', to: 'review', reason: 'ready' }, { kind: 'owner' });

    should(store.cards.get('F1')?.laneId).equal('review');
    should(ports.warnings.some(warning => warning.includes('could not be announced'))).be.true();
  });

  it('should refuse a move whose card is no longer at the gate the answer was about', async () => {
    const store = new MemoryBoardStore([boardTask({ laneId: 'implement' })]);
    const service = new BoardService(world({ store }));

    await service
      .act('F1', { action: 'move', to: 'review', reason: 'ready' }, { kind: 'owner' }, { laneId: 'tested', entry: 1 })
      .then(
        () => should.fail(undefined, undefined, 'a stale answer was written'),
        (error: unknown) => should(error).be.instanceOf(BoardError).and.match({ code: 'invalid' }),
      );

    should(store.cards.get('F1')?.laneId).equal('implement');
  });
});
