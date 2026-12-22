import { describe, it } from 'bun:test';
import should from 'should';
import { BoardError, BoardService } from '../../../daemon/lib/board/index.ts';
import { skipArchived } from '../../../daemon/lib/board/archived.ts';
import {
  boardTask,
  FakeFocus,
  MemoryBoardStore,
  PROJECT,
  OTHER_PROJECT,
  liveSession,
  rosterOf,
  world,
} from './support.ts';
import { workTask } from '../../support/work.ts';

/**
 * An archived project’s board is read-only (Projects, "Archived"): a new task on it and any change to one of its tasks are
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

  it('leaves archived cards out of automatic clash settlement until unarchive', async () => {
    // Arrange
    let archived = true;
    const cards = [
      boardTask({ files: ['app.ts'], createdAt: '2026-01-01T00:00:00.000Z' }),
      boardTask({ id: 'F2', files: ['app.ts'], createdAt: '2026-01-02T00:00:00.000Z' }),
    ];
    const ports = world({
      store: new MemoryBoardStore(cards),
      archived: async () => (archived ? 'old-site' : undefined),
    });
    const service = new BoardService(ports);
    // Act / Assert
    await service.settleAfterWrite();
    should(ports.store.writes).be.empty();
    archived = false;
    await service.settleAfterWrite();
    should(ports.store.cards.get('F2')?.dependsOn).deepEqual([{ task: { id: 'F1' }, until: 'shipped' }]);
  });
  it('refuses an owner refile into an archived destination before writing either board', async () => {
    // Arrange
    let archived = true;
    const ports = world({
      store: new MemoryBoardStore([boardTask({ laneId: 'doing' })]),
      archived: async id => (archived && id === OTHER_PROJECT ? 'old-site' : undefined),
    });
    const service = new BoardService(ports);
    const request = { action: 'refile', projectId: OTHER_PROJECT, reason: 'belongs there' } as const;
    // Act / Assert
    await should(service.act('F1', request, owner)).be.rejectedWith(/old-site is archived.*Unarchive/u);
    should(ports.store.writes).be.empty();
    should(ports.store.cards.get('F1')?.projectId).equal(PROJECT);
    archived = false;
    await service.act('F1', request, owner);
    should(ports.store.cards.get('F1')?.projectId).equal(OTHER_PROJECT);
  });

  it('leaves an ended ferret’s card with it until unarchive', async () => {
    // Arrange
    let archived = true;
    const task = boardTask({ owner: 'lead', assignee: 'child', laneId: 'doing' });
    const ports = world({
      store: new MemoryBoardStore([task]),
      archived: async () => (archived ? 'old-site' : undefined),
    });
    const service = new BoardService(ports);
    const roster = rosterOf([liveSession('lead'), liveSession('child', { lead: 'lead', status: 'stopped' })]);
    const settle = async <T>(work: (fresh: typeof roster) => Promise<T>) => await work(roster);
    // Act / Assert
    await should(service.returnToLead('F1', { lead: 'lead', from: 'child' }, settle, 'ended')).be.rejectedWith(
      /is archived.*Unarchive/u,
    );
    should(ports.store.writes).be.empty();
    archived = false;
    should(await service.returnToLead('F1', { lead: 'lead', from: 'child' }, settle, 'ended')).be.true();
    should(ports.store.cards.get('F1')?.assignee).equal('lead');
  });

  it('refuses a change to one of its tasks, leaves the task where it was, and says how to undo it', async () => {
    const store = new MemoryBoardStore([boardTask({ laneId: 'doing' })]);
    const service = new BoardService(world({ store, archived: archivedOnly('old-site') }));

    await service.act('F1', { action: 'note', text: 'ready' }, owner).then(
      () => should.fail(undefined, undefined, 'an archived board was written'),
      (error: unknown) =>
        should(error)
          .be.instanceOf(BoardError)
          .and.match({ code: 'forbidden', message: /old-site is archived.*read-only.*Unarchive/u }),
    );
    should(store.cards.get('F1')?.history.some(event => event.type === 'note')).be.false();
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
    const lifted = new MemoryBoardStore([boardTask({ laneId: 'doing' })]);
    await new BoardService(world({ store: lifted, archived: async () => undefined })).act(
      'F1',
      { action: 'note', text: 'ready' },
      owner,
    );
    should(lifted.cards.get('F1')?.history.at(-1)?.type).equal('note');
    const bare = new MemoryBoardStore([boardTask({ laneId: 'doing' })]);
    await new BoardService(world({ store: bare })).act('F1', { action: 'note', text: 'ready' }, owner);
    should(bare.cards.get('F1')?.history.at(-1)?.type).equal('note');
  });

  it('leaves a task on another board alone', async () => {
    const store = new MemoryBoardStore([boardTask({ laneId: 'doing' })]);
    const service = new BoardService(
      world({ store, archived: async projectId => (projectId === 'elsewhere' ? 'x' : undefined) }),
    );
    await service.act('F1', { action: 'note', text: 'ready' }, owner);
    should(store.cards.get('F1')?.history.at(-1)?.type).equal('note');
  });
});

/**
 * The rule: an archived board refuses every WRITE a person or a ferret makes (a new task, an action, `fy signal done`, a start
 * trigger, `fy task skip`, a spawn, a hand-over, the owner's start) with the same sentence. The one thing it still takes is what
 * the GitHub PR watcher learns, forward moves included: a merged PR is a fact about GitHub, so the card records it.
 */
describe('an archived project’s board, every other write', () => {
  const archived = archivedOnly('old-site');
  const held = { owner: 'lead', assignee: null };
  const READ_ONLY = /old-site is archived.*read-only.*Unarchive/u;
  const refused = async (run: () => Promise<unknown>) => {
    try {
      await run();
    } catch (error) {
      return error;
    }
    return should.fail(undefined, undefined, 'an archived board was written');
  };

  it('refuses a ferret’s done, and leaves the card and its history as they were', async () => {
    const focus = new FakeFocus();
    focus.focused.set('lead', { id: 'F1' });
    const ports = world({ store: new MemoryBoardStore([boardTask({ laneId: 'doing' })]), focus, archived });
    should(await refused(async () => await new BoardService(ports).signalDone('lead', 'built'))).match({
      code: 'forbidden',
      message: READ_ONLY,
    });
    should(ports.store.cards.get('F1')?.laneId).equal('doing');
    should(ports.store.writes).be.empty();
  });

  it('refuses a spawn, a hand-over and the owner’s start, and writes nothing', async () => {
    const ports = world({ store: new MemoryBoardStore([boardTask({ owner: 'lead' })]), archived });
    const service = new BoardService(ports);
    const request = {
      kind: 'feature',
      title: 'More work',
      ask: { text: 'a card', source: 'board' },
      parent: null,
      projectId: PROJECT,
    } as never;
    should(
      await refused(
        async () =>
          await service.spawn('F2', request, { owner: 'lead', by: 'lead', focus: 'child', projectId: PROJECT }),
      ),
    ).match({ message: READ_ONLY });
    should(await refused(async () => await service.requireHandOver('F1', 'lead'))).match({ message: READ_ONLY });
    should(await refused(async () => await service.handOver('F1', 'lead', 'child', held))).match({
      message: READ_ONLY,
    });
    should(await refused(async () => await service.assignForOwner('F1', 'child', held))).match({
      message: READ_ONLY,
    });
    should(ports.store.writes).be.empty();
  });

  it('leaves a Work task’s PR update for the unarchive (the typed skip), and writes nothing', async () => {
    // Arrange
    const task = workTask({}, { laneId: 'built' });
    const ports = world({ store: new MemoryBoardStore([task]), archived });
    const update = { link: [], observed: [], releases: [] };
    // Act
    const outcome = await new BoardService(ports).recordPullRequests('F1', update);
    // Assert
    should(outcome).deepEqual({ task: null, nudges: [] });
    should(ports.store.writes).be.empty();
    should(ports.store.cards.get('F1')).equal(task);
  });
});
