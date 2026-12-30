import { describe, it } from 'bun:test';
import {
  type Task,
  type TaskId,
  type TaskCreateRequestInput,
  CardCreateRequestSchema,
  PrLinkSchema,
} from '../../../contract/index.ts';
import should from 'should';
import { quickStart } from '../../../daemon/lib/work/quick-path.ts';
import { BoardError, BoardService, BoardUnavailableError } from '../../../daemon/lib/board/index.ts';
import {
  boardTask,
  DIRECTORY,
  FakeFocus,
  MemoryBoardStore,
  NOW,
  PROJECT,
  type ServiceWorld,
  world,
} from './support.ts';

/** What the untriaged tasks here are a part of: a triaged task at work. */
const PART = { of: 'F9' as TaskId, reads: false };

const create = (input: Partial<TaskCreateRequestInput> = {}) =>
  CardCreateRequestSchema.parse({
    kind: 'feature',
    title: 'Board store',
    ask: { text: 'build it', source: 'session:lead' },
    ...input,
  });

const serviceWith = (tasks: readonly Task[], overrides: Partial<ServiceWorld> = {}) => {
  const ports = world({ store: new MemoryBoardStore(tasks), ...overrides });
  return { ports, service: new BoardService(ports) };
};

const stored = (ports: ServiceWorld, id: string): Task => ports.store.cards.get(id) as Task;

describe('reserving a card id', () => {
  it('should take the next id of the kind from the counter, never reused', async () => {
    // Arrange
    const { service } = serviceWith([boardTask({ id: 'F7' })]);

    // Act
    const first = await service.reserve('feature');
    const second = await service.reserve('feature');
    const bug = await service.reserve('bug');

    // Assert
    should([first, second, bug]).deepEqual(['F8', 'F9', 'B1']);
  });

  it('should refuse before the daemon identity is open', async () => {
    // Arrange
    const { service } = serviceWith([], { machineId: () => undefined });

    // Act / Assert
    await should(service.reserve('feature')).be.rejectedWith(BoardUnavailableError);
  });
});

describe("a start's card", () => {
  it('should write the card under the reserved id, owned as told, and focus the session that works it', async () => {
    // Arrange
    const { ports, service } = serviceWith([boardTask({ id: 'F1', owner: 'lead', laneId: 'implement' })]);
    const id = await service.reserve('feature');

    // Act
    const made = await service.spawn(id, create({ parent: { id: 'F1' }, assignee: 'child' }), {
      owner: 'lead',
      by: 'lead',
      focus: 'child',
      projectId: PROJECT,
    });

    // Assert
    should(made).match({ id: 'F2', owner: 'lead', assignee: 'child', parent: { id: 'F1' }, laneId: 'new' });
    should(stored(ports, 'F2').history).deepEqual([
      { seq: 1, at: NOW, actor: { kind: 'daemon', ferret: 'lead' }, type: 'created', laneId: 'new' },
    ]);
    should(made.createdBy).deepEqual({ kind: 'daemon', ferret: 'lead' });
    should(ports.focus.focused.get('child')).deepEqual({ id: 'F2' });
    should(ports.focus.focused.has('lead')).be.false();
    should(ports.changes.events).deepEqual([{ ferret: 'lead', event: { projectId: PROJECT, taskIds: ['F2'] } }]);
  });

  it('should refuse a parent that is not a card here', async () => {
    // Arrange
    const { service } = serviceWith([]);
    const spawn = { owner: 'lead', by: 'lead', focus: 'lead', projectId: PROJECT };

    // Act / Assert
    await should(service.spawn('F1', create({ parent: { id: 'F99' } }), spawn)).be.rejectedWith(BoardError);
  });

  it('should keep the card and say so when its session cannot be focused', async () => {
    // Arrange
    const { ports, service } = serviceWith([], { focus: new FakeFocus(new Set(), true) });

    // Act
    await service.spawn('F1', create(), { owner: 'lead', by: 'lead', focus: 'lead', projectId: PROJECT });

    // Assert
    should(ports.store.cards.has('F1')).be.true();
    should(ports.warnings).deepEqual(['could not focus lead on &F1']);
  });
});

describe('signal done on the card', () => {
  const focused = (ferret: string, id: string) => {
    const focus = new FakeFocus();
    focus.focused.set(ferret, { id });
    return focus;
  };

  it('should note the message on the card in one write', async () => {
    // Arrange
    const { ports, service } = serviceWith(
      [boardTask({ id: 'F2', owner: 'lead', assignee: 'child', laneId: 'doing' })],
      { focus: focused('child', 'F2'), helpers: DIRECTORY },
    );

    // Act
    const done = await service.signalDone('child', 'built and tested');

    // Assert
    should(done).have.property('reportOf', 'child');
    should(done?.task.id).equal('F2');
    should(stored(ports, 'F2').history.slice(1)).match([
      { type: 'note', text: 'done: built and tested', actor: { kind: 'ferret', name: 'child', ferret: 'child' } },
    ]);
    should(ports.store.writes).have.length(1);
    should(ports.changes.events.map(each => each.ferret)).deepEqual(['child']);
  });

  it('should end the card in Done with no spec when its lead says done: started, its PR merged', async () => {
    // Arrange: a card nobody triaged, started on the quick path (Doing), its green PR merged (Built)
    const quick = quickStart(boardTask({ id: 'F2', owner: 'lead', assignee: 'child' }), NOW, [], PART);
    const built = {
      ...boardTask({ id: 'F2', owner: 'lead', assignee: 'child' }),
      work: { ...(quick?.work as Task['work']), stage: 'built' as const, milestones: { builtAt: NOW } },
    };
    const { ports, service } = serviceWith([built], { focus: focused('lead', 'F2'), helpers: DIRECTORY });

    // Act
    const done = await service.signalDone('lead', 'built and tested');
    should(done).not.have.property('reportOf');

    // Assert
    should(done?.task.work.stage).equal('done');
    should(done?.task.laneId).equal('done');
    should(stored(ports, 'F2').work.spec).be.undefined();
    should(
      stored(ports, 'F2')
        .history.slice(-2)
        .map(each => each.type),
    ).deepEqual(['note', 'staged']);
  });

  /** A quick card at Doing with one PR of the given state (`unknown` = linked, not polled yet). */
  const quickWithPr = (state: 'open' | 'unknown'): Task => {
    const quick = quickStart(boardTask({ id: 'F2', owner: 'lead', assignee: 'child' }), NOW, [], PART);
    const base = boardTask({ id: 'F2', owner: 'lead', assignee: 'child' });
    return {
      ...base,
      work: quick?.work as Task['work'],
      links: {
        ...base.links,
        prs: [
          PrLinkSchema.parse({
            url: 'https://github.com/kirinnee/ferretry/pull/940',
            number: 940,
            repo: 'kirinnee/ferretry',
            state,
            draft: false,
            checks: state === 'open' ? 'passing' : 'none',
            checksRevision: 'a'.repeat(40),
            mergedAt: null,
            mergeSha: null,
            releasedIn: null,
            polledAt: state === 'open' ? NOW : null,
          }),
        ],
      },
    };
  };

  it('should keep a lead’s done while its PR is still open, and not lose it', async () => {
    const { ports, service } = serviceWith([quickWithPr('open')], { focus: focused('lead', 'F2') });

    const done = await service.signalDone('lead', 'PR is up');

    // Assert: still at work (the PR holds it back) but the done is on the task
    should(done?.task.work.stage).equal('work');
    should(stored(ports, 'F2').work.doneSignalledAt).equal(NOW);
  });

  it('should hold the done for a PR just linked that GitHub has not answered for yet', async () => {
    const { ports, service } = serviceWith([quickWithPr('unknown')], { focus: focused('lead', 'F2') });

    const done = await service.signalDone('lead', 'PR is up');

    should(done?.task.work.stage).equal('work');
    should(stored(ports, 'F2').work.doneSignalledAt).equal(NOW);
  });

  it('should finish at once when the GitHub watch is off: nothing would ever resolve the just-linked PR', async () => {
    const { ports, service } = serviceWith([quickWithPr('unknown')], {
      focus: focused('lead', 'F2'),
      githubWatching: () => false,
    });

    const done = await service.signalDone('lead', 'PR is up');

    should(done?.task.work.stage).equal('done');
    should(stored(ports, 'F2').work.doneSignalledAt).be.undefined();
  });

  it('should leave a card where it is when a helper signals done, whatever it is: its lead moves it', async () => {
    // Arrange
    const { ports, service } = serviceWith([quickWithPr('unknown')], {
      focus: focused('child', 'F2'),
      helpers: DIRECTORY,
      githubWatching: () => false,
    });

    // Act
    const done = await service.signalDone('child', 'built and tested');

    // Assert
    should(done?.task.work.stage).equal('work');
    should(stored(ports, 'F2').work.stage).equal('work');
    should(stored(ports, 'F2').work.doneSignalledAt).be.undefined();
  });

  it('should note a bare done on the card as signalled', async () => {
    // Arrange
    const quiet = serviceWith([boardTask({ laneId: 'new' })], { focus: focused('lead', 'F1') });

    // Act
    await quiet.service.signalDone('lead', undefined);

    // Assert
    should(stored(quiet.ports, 'F1').history[1]).match({ type: 'note', text: 'signalled done' });
  });

  it('should do nothing for a session with no focus card here', async () => {
    // Arrange
    const none = serviceWith([boardTask()]);
    const elsewhere = new FakeFocus();
    elsewhere.focused.set('lead', { id: 'F1', machineId: 'another-machine' });
    const remote = serviceWith([boardTask()], { focus: elsewhere });
    const vanished = serviceWith([], { focus: focused('lead', 'F1') });

    // Act / Assert
    should(await none.service.signalDone('lead', 'done')).be.null();
    should(await remote.service.signalDone('lead', 'done')).be.null();
    should(await vanished.service.signalDone('lead', 'done')).be.null();
    should(none.ports.store.writes).be.empty();
  });

  it('should refuse a ferret that may not note the card it is focused on', async () => {
    // Arrange
    const { service } = serviceWith([boardTask({ owner: 'lead' })], { focus: focused('stranger', 'F1') });

    // Act / Assert
    await should(service.signalDone('stranger', 'done')).be.rejectedWith({ code: 'forbidden' });
  });
});
