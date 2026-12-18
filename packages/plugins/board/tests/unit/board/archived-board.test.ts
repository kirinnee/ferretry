import { describe, it } from 'bun:test';
import should from 'should';
import { BoardError, BoardService } from '../../../daemon/lib/board/index.ts';
import { skipArchived } from '../../../daemon/lib/board/archived.ts';
import { boardTask, MemoryBoardStore, PROJECT, world } from './support.ts';

/**
 * An archived project's board is read-only (Projects, "Archived"): a new task on it and any change to one of its tasks are
 * refused with a sentence naming the project and the way back, while every read still works. Another board is unaffected.
 */
const archivedOnly = (name: string) => async (projectId: string) => (projectId === PROJECT ? name : undefined);
const owner = { kind: 'owner' } as const;

describe('an archived project’s board', () => {
  it('does not hide another kind of refusal in a background write', async () => {
    const error = new BoardError('invalid', 'bad update');
    await skipArchived(async () => {
      throw error;
    }, null).then(
      () => should.fail(undefined, undefined, 'another error was hidden'),
      (caught: unknown) => should(caught).equal(error),
    );
  });

  it('refuses a change to one of its tasks, leaves the task where it was, and says how to undo it', async () => {
    const store = new MemoryBoardStore([boardTask({ laneId: 'implement' })]);
    const service = new BoardService(world({ store, archived: archivedOnly('old-site') }));

    await service.act('F1', { action: 'move', to: 'review', reason: 'ready' }, owner).then(
      () => should.fail(undefined, undefined, 'an archived board was written'),
      (error: unknown) =>
        should(error)
          .be.instanceOf(BoardError)
          .and.match({ code: 'forbidden', message: /old-site is archived.*read-only.*Unarchive/u }),
    );
    should(store.cards.get('F1')?.laneId).equal('implement');
  });

  it('refuses a new task on it, and still lets the task be read', async () => {
    const store = new MemoryBoardStore([boardTask()]);
    const service = new BoardService(world({ store, archived: archivedOnly('old-site') }));

    await service
      .create(
        {
          kind: 'feature',
          title: 'More work',
          ask: { text: 'a card from the app', source: 'board' },
          assignee: 'lead',
          projectId: PROJECT,
        } as never,
        owner,
      )
      .then(
        () => should.fail(undefined, undefined, 'a task was made on an archived board'),
        (error: unknown) => should(error).be.instanceOf(BoardError).and.match({ code: 'forbidden' }),
      );
    should((await service.card('F1')).card.id).equal('F1');
  });

  it('writes normally once the project is not archived, and where no check is wired', async () => {
    const lifted = new MemoryBoardStore([boardTask({ laneId: 'implement' })]);
    await new BoardService(world({ store: lifted, archived: async () => undefined })).act(
      'F1',
      { action: 'move', to: 'review', reason: 'ready' },
      owner,
    );
    should(lifted.cards.get('F1')?.laneId).equal('review');
    const bare = new MemoryBoardStore([boardTask({ laneId: 'implement' })]);
    await new BoardService(world({ store: bare })).act('F1', { action: 'move', to: 'review', reason: 'ready' }, owner);
    should(bare.cards.get('F1')?.laneId).equal('review');
  });

  it('leaves a task on another board alone', async () => {
    const store = new MemoryBoardStore([boardTask({ laneId: 'implement' })]);
    const service = new BoardService(
      world({ store, archived: async projectId => (projectId === 'elsewhere' ? 'x' : undefined) }),
    );
    await service.act('F1', { action: 'move', to: 'review', reason: 'ready' }, owner);
    should(store.cards.get('F1')?.laneId).equal('review');
  });
});
