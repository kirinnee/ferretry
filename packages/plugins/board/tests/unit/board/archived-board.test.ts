import { describe, it } from 'bun:test';
import should from 'should';
import { BoardError, BoardService } from '../../../daemon/lib/board/index.ts';
import { boardTask, FakeFocus, MemoryBoardStore, PROJECT, world } from './support.ts';

/**
 * An archived project’s board is read-only (Projects, "Archived"): a new task on it and any change to one of its tasks are
 * refused with a sentence naming the project and the way back, while every read still works. Another board is unaffected.
 */
const archivedOnly = (name: string) => async (projectId: string) => (projectId === PROJECT ? name : undefined);
const owner = { kind: 'owner' } as const;

describe('an archived project’s board', () => {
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
    const ports = world({ store: new MemoryBoardStore([boardTask({ laneId: 'implement' })]), focus, archived });
    should(await refused(async () => await new BoardService(ports).signalDone('lead', 'built'))).match({
      code: 'forbidden',
      message: READ_ONLY,
    });
    should(ports.store.cards.get('F1')?.laneId).equal('implement');
    should(ports.store.writes).be.empty();
  });

  it('refuses a start trigger and a skip, and records neither', async () => {
    const ports = world({ store: new MemoryBoardStore([boardTask({ laneId: 'backlog' })]), archived });
    const service = new BoardService(ports);
    should(await refused(async () => await service.trigger('F1', 'work.started'))).match({ message: READ_ONLY });
    should(
      await refused(async () => await service.skip({ reason: 'chit-chat' }, { kind: 'ferret', ferret: 'lead' })),
    ).match({ message: READ_ONLY });
    should(ports.store.writes).be.empty();
    should(await ports.focus.skipOf('lead')).be.null();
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

  it('still records a merged PR the GitHub watcher saw, and moves the card forward', async () => {
    const url = 'https://github.com/kirinnee/ferretry/pull/940';
    const sha = 'a'.repeat(40);
    const pr = {
      url,
      number: 940,
      repo: 'kirinnee/ferretry',
      state: 'open',
      draft: false,
      checks: 'passing',
      mergedAt: null,
      mergeSha: null,
      releasedIn: null,
      polledAt: null,
    };
    const task = boardTask({
      laneId: 'review',
      workflow: 'quick',
      links: { prs: [pr], branch: null, commits: [], docs: [] },
    } as never);
    const ports = world({ store: new MemoryBoardStore([task]), archived });
    const outcome = await new BoardService(ports).recordPullRequests('F1', {
      link: [],
      observed: [
        { url, state: 'merged', draft: false, checks: 'passing', mergedAt: '2026-10-30T09:00:00Z', mergeSha: sha },
      ],
      releases: [],
      runningVersion: null,
    });
    should(outcome.task?.links.prs[0]?.state).equal('merged');
    should(ports.store.writes).have.length(1);
    should(ports.store.cards.get('F1')?.laneId).not.equal('review');
  });
});
