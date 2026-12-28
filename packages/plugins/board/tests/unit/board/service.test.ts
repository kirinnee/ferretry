import { describe, it } from 'bun:test';
import {
  BoardQuerySchema,
  type Task,
  type TaskActionRequestInput,
  CardActionRequestSchema,
  type TaskCreateRequestInput,
  CardCreateRequestSchema,
  taskRevision,
} from '../../../contract/index.ts';
import should from 'should';
import {
  TaskAskLinks,
  type AskThread,
  type BoardCaller,
  BoardError,
  BoardIndex,
  BoardService,
  BoardUnavailableError,
  DEPENDENCY_SECTION,
  LivenessActivityDeriver,
  neighbourhoodOf,
} from '../../../daemon/lib/board/index.ts';
import {
  AGENT_ASK,
  boardTask,
  FakeFocus,
  FakeParents,
  FakeSessions,
  MACHINE,
  MemoryBoardStore,
  NOW,
  OTHER_PROJECT,
  PROJECT,
  type ServiceWorld,
  world,
} from './support.ts';

const owner: BoardCaller = { kind: 'owner' };
const daemon: BoardCaller = { kind: 'daemon' };
const ferret = (ferret: string): BoardCaller => ({ kind: 'ferret', ferret });
const lead = ferret('lead');
const child = ferret('child');
const stranger = ferret('stranger');
const LEAD_HELD = { owner: 'lead', assignee: null } as const;
const HANDED_DOWN_HELD = { owner: 'owner-lead', assignee: 'lead' } as const;

const create = (input: Partial<TaskCreateRequestInput> = {}) =>
  CardCreateRequestSchema.parse({
    kind: 'feature',
    title: 'Board store',
    ask: { text: 'build it', source: 'owner' },
    ...input,
  });
const action = (input: TaskActionRequestInput) => CardActionRequestSchema.parse(input);

/** A service over a store already holding `tasks`. */
const serviceWith = (tasks: readonly Task[], overrides: Partial<ServiceWorld> = {}) => {
  const ports = world({ store: MemoryBoardStore.ofParts(tasks), ...overrides });
  return { ports, service: new BoardService(ports) };
};

const stored = (ports: ServiceWorld, id = 'F1'): Task => ports.store.cards.get(id) as Task;
const lastEvent = (ports: ServiceWorld, id = 'F1') => stored(ports, id).history.at(-1);

async function refusal(work: Promise<unknown>): Promise<BoardError> {
  const error = await work.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  should(error).be.instanceOf(BoardError);
  return error as BoardError;
}

describe('creating a card', () => {
  it('should number cards per kind across the machine', async () => {
    // Arrange
    const { service } = serviceWith([boardTask({ id: 'F7' })]);

    // Act
    const feature = await service.create(create(), lead);
    const bug = await service.create(create({ kind: 'bug' }), child);

    // Assert
    should(feature.card.id).equal('F8');
    should(bug.card.id).equal('B1');
  });

  it("should make the owner's card owned by the ferret it names, and focus nobody", async () => {
    // Arrange
    const { ports, service } = serviceWith([]);

    // Act
    const response = await service.create(create({ assignee: 'worker', projectId: PROJECT }), owner);

    // Assert
    should(response.card).match({ owner: 'worker', assignee: 'worker', createdBy: { kind: 'owner' } });
    should(ports.focus.focused.size).equal(0);
    should(ports.changes.events[0]?.ferret).equal('worker');
  });

  it('should refuse an owner card with no ferret to own it', async () => {
    // Act
    const error = await refusal(serviceWith([]).service.create(create(), owner));

    // Assert
    should(error.code).equal('invalid');
  });

  it('should let the assignee of a card add a child under it, and nobody unrelated', async () => {
    // Arrange
    const parent = boardTask({ owner: 'lead', assignee: 'child' });
    const { service } = serviceWith([parent]);

    // Act
    const sub = await service.create(create({ parent: { id: 'F1' } }), child);
    const refused = await refusal(service.create(create({ parent: { id: 'F1' } }), stranger));

    // Assert
    should(sub.card.parent).eql({ id: 'F1' });
    should(refused.code).equal('forbidden');
  });

  it.each([
    { name: 'a parent on another machine', input: { parent: { id: 'F1', machineId: 'mac' } }, code: 'invalid' },
    { name: 'a missing parent', input: { parent: { id: 'F9' } }, code: 'not-found' },
    { name: 'a missing dependency', input: { dependsOn: [{ task: { id: 'F9' } }] }, code: 'not-found' },
  ])('should refuse $name', async ({ input, code }) => {
    // Act
    const error = await refusal(
      serviceWith([boardTask()]).service.create(create(input as Partial<TaskCreateRequestInput>), lead),
    );

    // Assert
    should(error.code).equal(code);
  });

  it('should record a dependency named at create', async () => {
    // Act
    const response = await serviceWith([boardTask()]).service.create(
      create({ dependsOn: [{ task: { id: 'F1' }, until: 'released' }] }),
      lead,
    );

    // Assert
    should(response.card.dependsOn).eql([{ task: { id: 'F1' }, until: 'released' }]);
    should(response.card.blockedBy).eql([{ id: 'F1' }]);
  });

  it('should refuse to write before the machine identity is open', async () => {
    // Act
    const error = await serviceWith([], { machineId: () => undefined })
      .service.create(create(), lead)
      .catch((thrown: unknown) => thrown);

    // Assert
    should(error).be.instanceOf(BoardUnavailableError);
  });

  it('should refuse an id the counter issued twice instead of overwriting the card', async () => {
    // Arrange
    const store = new MemoryBoardStore([boardTask({ id: 'F1' })]);
    store.allocateId = async () => 'F1';

    // Act
    const error = await serviceWith([], { store })
      .service.create(create(), lead)
      .catch((thrown: unknown) => thrown);

    // Assert
    should(error).be.instanceOf(BoardUnavailableError);
    should((error as BoardUnavailableError).detail).containEql('F1');
  });
});

describe('dependencies', () => {
  it('should add one inside the board-wide dependency section', async () => {
    // Arrange
    const { ports, service } = serviceWith([boardTask(), boardTask({ id: 'F2' })]);

    // Act
    const response = await service.act('F1', action({ action: 'depend', task: { id: 'F2' } }), lead);

    // Assert
    should(response.card.dependsOn).eql([{ task: { id: 'F2' }, until: 'shipped' }]);
    should(response.card.blockedBy).eql([{ id: 'F2' }]);
    should(lastEvent(ports)).match({ type: 'depended', task: { id: 'F2' }, until: 'shipped' });
    should(ports.sections).eql([DEPENDENCY_SECTION]);
  });

  it("should let any ferret depend its own card on anybody's", async () => {
    // Arrange
    const { ports, service } = serviceWith([boardTask({ owner: 'stranger' }), boardTask({ id: 'F2', owner: 'lead' })]);

    // Act
    await service.act('F1', action({ action: 'depend', task: { id: 'F2' } }), stranger);

    // Assert
    should(stored(ports).dependsOn.length).equal(1);
  });

  it('should refuse a dependency that closes a cycle, naming it', async () => {
    // Arrange
    const { service } = serviceWith([
      boardTask(),
      boardTask({ id: 'F2', dependsOn: [{ task: { id: 'F1' }, until: 'shipped' }] }),
    ]);

    // Act
    const error = await refusal(service.act('F1', action({ action: 'depend', task: { id: 'F2' } }), lead));

    // Assert
    should(error.code).equal('cycle');
    should(error.message).containEql('&F1 -> &F2 -> &F1');
  });

  it.each([
    { name: 'itself', task: { id: 'F1' }, code: 'invalid' },
    { name: 'a task on another machine', task: { id: 'F2', machineId: 'mac' }, code: 'invalid' },
    { name: 'a missing task', task: { id: 'F9' }, code: 'not-found' },
    { name: 'a task it already depends on', task: { id: 'F2' }, code: 'invalid' },
  ])('should refuse a dependency on $name', async ({ task, code }) => {
    // Arrange
    const { service } = serviceWith([
      boardTask({ dependsOn: [{ task: { id: 'F2' }, until: 'shipped' }] }),
      boardTask({ id: 'F2' }),
    ]);

    // Act
    const error = await refusal(service.act('F1', action({ action: 'depend', task }), lead));

    // Assert
    should(error.code).equal(code);
  });

  it('should keep an override when the wait changes', async () => {
    // Arrange
    const overridden = { by: 'owner' as const, reason: 'ok', at: NOW };
    const { ports, service } = serviceWith([
      boardTask({ dependsOn: [{ task: { id: 'F2' }, until: 'shipped', override: overridden }] }),
      boardTask({ id: 'F2' }),
    ]);

    // Act
    await service.act('F1', action({ action: 'depend', task: { id: 'F2' }, until: 'released' }), lead);

    // Assert
    should(stored(ports).dependsOn).eql([{ task: { id: 'F2' }, until: 'released', override: overridden }]);
  });

  it('should remove one with a reason, and refuse one it does not have', async () => {
    // Arrange
    const { ports, service } = serviceWith([
      boardTask({ dependsOn: [{ task: { id: 'F2' }, until: 'shipped' }] }),
      boardTask({ id: 'F2' }),
    ]);

    // Act
    await service.act('F1', action({ action: 'undepend', task: { id: 'F2' }, reason: 'not needed' }), lead);
    const again = await refusal(
      service.act('F1', action({ action: 'undepend', task: { id: 'F2' }, reason: 'x' }), lead),
    );

    // Assert
    should(stored(ports).dependsOn).eql([]);
    should(lastEvent(ports)).match({ type: 'undepended', reason: 'not needed' });
    should(again.code).equal('invalid');
  });
});

describe('everything else on a card', () => {
  it('should focus the calling ferret without writing the card', async () => {
    // Arrange
    const { ports, service } = serviceWith([boardTask()]);

    // Act
    await service.act('F1', action({ action: 'focus' }), lead);

    // Assert
    should(ports.focus.focused.get('lead')).eql({ id: 'F1' });
    should(ports.store.writes).eql([]);
    should(ports.changes.events).eql([]);
  });

  it('should refuse focus for the owner and for a session that is gone', async () => {
    // Arrange
    const { service } = serviceWith([boardTask({ assignee: 'ghost' })]);

    // Act
    const human = await refusal(service.act('F1', action({ action: 'focus' }), owner));
    const ghost = await refusal(service.act('F1', action({ action: 'focus' }), ferret('ghost')));

    // Assert
    should(human.code).equal('invalid');
    should(ghost.code).equal('not-found');
  });

  it("should record a ferret's skip on its own session, stamped now, without touching a card", async () => {
    // Arrange
    const { ports, service } = serviceWith([boardTask()]);

    // Act
    const recorded = await service.skip({ reason: 'chit-chat, nothing to track' }, lead);

    // Assert
    should(recorded).eql({ ferret: 'lead', skip: { reason: 'chit-chat, nothing to track', at: NOW } });
    should(ports.focus.skips.get('lead')).eql({ reason: 'chit-chat, nothing to track', at: NOW });
    should(ports.store.writes).eql([]);
    should(ports.changes.events).eql([]);
  });

  it('should clear a standing skip when the ferret takes a card', async () => {
    // Arrange
    const { ports, service } = serviceWith([boardTask()]);
    await service.skip({ reason: 'chit-chat' }, lead);

    // Act
    await service.act('F1', action({ action: 'focus' }), lead);

    // Assert
    should(await ports.focus.skipOf('lead')).be.null();
  });

  it('should refuse a skip from the owner or the daemon, and for a session that is gone', async () => {
    // Arrange
    const { service } = serviceWith([boardTask()]);

    // Act
    const human = await refusal(service.skip({ reason: 'x' }, owner));
    const machine = await refusal(service.skip({ reason: 'x' }, daemon));
    const ghost = await refusal(service.skip({ reason: 'x' }, ferret('ghost')));

    // Assert
    should(human.code).equal('invalid');
    should(machine.code).equal('invalid');
    should(ghost.code).equal('not-found');
  });

  it('should block and unblock on the outside world only', async () => {
    // Arrange
    const { ports, service } = serviceWith([boardTask()]);

    // Act
    await service.act('F1', action({ action: 'block', reason: 'waiting on GitHub' }), lead);
    const blocked = stored(ports).blocked;
    const view = await service.card('F1');
    await service.act('F1', action({ action: 'unblock' }), lead);
    const again = await refusal(service.act('F1', action({ action: 'unblock', reason: 'x' }), lead));

    // Assert
    should(blocked).eql({ on: 'external', reason: 'waiting on GitHub', since: NOW });
    should(view.card.activity).equal('idle');
    should(stored(ports).blocked).be.null();
    should(lastEvent(ports)).match({ type: 'unblocked', reason: null });
    should(again.code).equal('invalid');
  });

  it('should refuse to block a dropped card', async () => {
    // Act
    const error = await refusal(
      serviceWith([boardTask({ dropped: { reason: 'no', at: NOW } })]).service.act(
        'F1',
        action({ action: 'block', reason: 'x' }),
        lead,
      ),
    );

    // Assert
    should(error.code).equal('invalid');
  });

  it('should let the owner side drop, not the assignee, and only once', async () => {
    // Arrange
    const { ports, service } = serviceWith([boardTask({ assignee: 'child' })]);

    // Act
    const assignee = await refusal(service.act('F1', action({ action: 'drop', reason: 'superseded' }), child));
    await service.act('F1', action({ action: 'drop', reason: 'superseded' }), lead);
    const twice = await refusal(service.act('F1', action({ action: 'drop', reason: 'again' }), lead));

    // Assert
    should(assignee.code).equal('forbidden');
    should(stored(ports).dropped).eql({ reason: 'superseded', at: NOW });
    should(twice.code).equal('invalid');
  });

  it('should append a clarification verbatim', async () => {
    // Arrange
    const { ports, service } = serviceWith([boardTask()]);

    // Act
    await service.act('F1', action({ action: 'clarify', text: 'also the phone', source: 'owner, chat' }), lead);

    // Assert
    should(stored(ports).clarifications).eql([
      { text: 'also the phone', source: 'owner, chat', at: NOW, by: { kind: 'ferret', name: 'lead', ferret: 'lead' } },
    ]);
    should(lastEvent(ports)).match({ type: 'clarified', text: 'also the phone' });
  });

  it('should link each kind once', async () => {
    // Arrange
    const { ports, service } = serviceWith([boardTask()]);
    const url = 'https://github.com/kirinnee/ferretry/pull/930';
    const links: TaskActionRequestInput[] = [
      { action: 'link', pr: url },
      { action: 'link', branch: 'feat/board-store' },
      { action: 'link', commit: 'abc123' },
      { action: 'link', doc: 'docs/board.md' },
    ];

    // Act
    for (const link of links) await service.act('F1', action(link), lead);
    const refusals = await Promise.all(
      links.map(async link => (await refusal(service.act('F1', action(link), lead))).code),
    );

    // Assert
    should(stored(ports).links).eql({
      prs: [
        {
          url,
          number: 930,
          repo: 'kirinnee/ferretry',
          state: 'unknown',
          draft: false,
          checks: 'none',
          mergedAt: null,
          mergeSha: null,
          releasedIn: null,
          polledAt: null,
        },
      ],
      branch: 'feat/board-store',
      commits: ['abc123'],
      docs: ['docs/board.md'],
    });
    should(refusals).eql(['invalid', 'invalid', 'invalid', 'invalid']);
  });

  it('should let the owner side reassign, once per change', async () => {
    // Arrange
    const { ports, service } = serviceWith([boardTask({ assignee: 'child' })]);

    // Act
    const assignee = await refusal(service.act('F1', action({ action: 'assign', assignee: 'worker' }), child));
    await service.act('F1', action({ action: 'assign', assignee: 'worker' }), lead);
    const same = await refusal(service.act('F1', action({ action: 'assign', assignee: 'worker' }), lead));

    // Assert
    should(assignee.code).equal('forbidden');
    should(lastEvent(ports)).match({ type: 'assigned', from: 'child', to: 'worker' });
    should(same.code).equal('invalid');
  });

  it('should note', async () => {
    // Arrange
    const { ports, service } = serviceWith([boardTask()]);

    // Act
    await service.act('F1', action({ action: 'note', text: 'surveying origin/main' }), lead);

    // Assert
    should(lastEvent(ports)).match({ type: 'note', text: 'surveying origin/main' });
  });

  it('should let the assignee fill the card, but keep the title and brief for the owner side', async () => {
    // Arrange
    const { ports, service } = serviceWith([boardTask({ assignee: 'child' })]);

    // Act
    await service.act(
      'F1',
      action({ action: 'edit', summary: 'one file per task', premise: 'the store collides' }),
      child,
    );
    const retitle = await refusal(service.act('F1', action({ action: 'edit', title: 'Board v2' }), child));
    await service.act(
      'F1',
      action({ action: 'edit', title: 'Board v2', terms: [{ term: 'Lane', meaning: 'a column' }] }),
      lead,
    );
    const nothing = await refusal(service.act('F1', action({ action: 'edit', title: 'Board v2' }), lead));

    // Assert
    should(stored(ports)).match({ summary: 'one file per task', premise: 'the store collides', title: 'Board v2' });
    should(
      stored(ports)
        .history.filter(event => event.type === 'field-edited')
        .map(event => event.field),
    ).eql(['summary', 'premise', 'title', 'terms']);
    should(retitle.code).equal('forbidden');
    should(nothing.code).equal('invalid');
  });

  it('should keep How to test from the create, and record a rewrite as its own edit', async () => {
    // Arrange
    const { ports, service } = serviceWith([]);

    // Act
    const created = await service.create(create({ howToTest: '1. Open the Board' }), lead);
    await service.act(
      created.card.id,
      action({ action: 'edit', howToTest: '1. Open the Board\n2. Tap the task' }),
      lead,
    );

    // Assert
    should(stored(ports)).match({ howToTest: '1. Open the Board\n2. Tap the task' });
    should(lastEvent(ports)).match({ type: 'field-edited', field: 'howToTest' });
  });

  it('should keep a status from the create, and record each rewrite as one edit that names status, not its text', async () => {
    // Arrange
    const { ports, service } = serviceWith([]);
    const first = { now: 'designing', doneSoFar: '', next: '' };
    const second = { now: 'writing the route', doneSoFar: '- design', next: '1. CLI' };

    // Act
    const created = await service.create(create({ progress: first }), lead);
    const kept = stored(ports).progress;
    await service.act(created.card.id, action({ action: 'edit', progress: second }), lead);

    // Assert
    should(kept).eql(first);
    should(stored(ports).progress).eql(second);
    should(lastEvent(ports)).eql({ ...lastEvent(ports), type: 'field-edited', field: 'progress' });
    should(JSON.stringify(lastEvent(ports))).not.containEql('writing the route');
  });

  it('should merge the parts an edit names into the card status, so two partial edits never undo each other', async () => {
    // Arrange — the holder rewrites Now while the lead rewrites Done so far, neither having read the other's edit.
    const { ports, service } = serviceWith([]);
    const created = await service.create(create({ progress: { now: 'a', doneSoFar: 'b', next: 'c' } }), lead);

    // Act
    await service.act(created.card.id, action({ action: 'edit', progress: { now: 'testing' } }), lead);
    await service.act(created.card.id, action({ action: 'edit', progress: { doneSoFar: '- PR 1' } }), lead);

    // Assert
    should(stored(ports).progress).eql({ now: 'testing', doneSoFar: '- PR 1', next: 'c' });
  });

  it('should start a card with no status from empty parts when an edit names only one', async () => {
    // Arrange
    const { ports, service } = serviceWith([]);
    const created = await service.create(create(), lead);

    // Act
    await service.act(created.card.id, action({ action: 'edit', progress: { next: '1. CLI' } }), lead);

    // Assert
    should(stored(ports).progress).eql({ now: '', doneSoFar: '', next: '1. CLI' });
  });

  it('should leave a card made without a status with none, and refuse a status edit that changes nothing', async () => {
    // Arrange
    const { ports, service } = serviceWith([]);
    const status = { now: 'x', doneSoFar: '', next: '' };

    // Act
    const created = await service.create(create(), lead);
    const none = stored(ports);
    await service.act(created.card.id, action({ action: 'edit', progress: status }), lead);
    const same = await refusal(service.act(created.card.id, action({ action: 'edit', progress: { ...status } }), lead));

    // Assert
    should(none).not.have.property('progress');
    should(same.code).equal('invalid');
  });

  it('should refuse a patch written against an older revision, and apply one written against the current', async () => {
    // Arrange: the task's revision is the seq of its newest history event (`taskRevision`)
    const { ports, service } = serviceWith([]);
    const created = await service.create(create({}), lead);
    const read = taskRevision(created.card);
    await service.act(created.card.id, action({ action: 'edit', summary: 'somebody else wrote first' }), lead);

    // Act
    const stale = await refusal(
      service.act(created.card.id, action({ action: 'edit', revision: read, summary: 'an old reading' }), lead),
    );
    await service.act(
      created.card.id,
      action({ action: 'edit', revision: taskRevision(stored(ports)), summary: 'read, then written' }),
      lead,
    );

    // Assert
    should(stale.code).equal('version-conflict');
    should(stale.message).match(/changed since you read it: read it again \(task show F\d+ --yaml\)/u);
    should(stored(ports).summary).equal('read, then written');
  });

  it('should let the assignee write How to test without owner standing', async () => {
    // Arrange
    const { ports, service } = serviceWith([boardTask({ assignee: 'child' })]);

    // Act
    await service.act('F1', action({ action: 'edit', howToTest: '1. Run fy task show F1' }), child);

    // Assert
    should(stored(ports).howToTest).equal('1. Run fy task show F1');
  });

  it('should claim and release files', async () => {
    // Arrange
    const { ports, service } = serviceWith([boardTask()]);

    // Act
    await service.act('F1', action({ action: 'file', path: 'src/lib/board/service.ts' }), lead);
    const twice = await refusal(service.act('F1', action({ action: 'file', path: 'src/lib/board/service.ts' }), lead));
    await service.act('F1', action({ action: 'file', path: 'src/lib/board/service.ts', release: true }), lead);
    const absent = await refusal(
      service.act('F1', action({ action: 'file', path: 'src/lib/board/service.ts', release: true }), lead),
    );

    // Assert
    should(stored(ports).files).eql([]);
    should(lastEvent(ports)).match({ type: 'file-released', reason: null });
    should(twice.code).equal('invalid');
    should(absent.code).equal('invalid');
  });

  it('should reorder for the owner side', async () => {
    // Arrange
    const { ports, service } = serviceWith([boardTask()]);

    // Act
    await service.act('F1', action({ action: 'order', order: 3 }), lead);
    const same = await refusal(service.act('F1', action({ action: 'order', order: 3 }), lead));

    // Assert
    should(lastEvent(ports)).match({ type: 'ordered', from: null, to: 3 });
    should(same.code).equal('invalid');
  });

  describe('re-parenting a card', () => {
    const tasks = () => [
      boardTask({ id: 'F1', owner: 'lead', assignee: 'child', askedBy: 'agent' }),
      boardTask({ id: 'F2', owner: 'lead' }),
      boardTask({ id: 'F3', owner: 'stranger', assignee: 'stranger' }),
    ];

    it('should move the card under another, with the words in its history', async () => {
      // Arrange
      const { ports, service } = serviceWith(tasks());

      // Act
      const response = await service.act(
        'F1',
        action({ action: 'reparent', parent: { id: 'F2' }, reason: 'it is part of the board work' }),
        lead,
      );

      // Assert
      should(response.card.parent).eql({ id: 'F2' });
      should(stored(ports).parent).eql({ id: 'F2' });
      should(lastEvent(ports)).match({
        type: 'reparented',
        from: null,
        to: { id: 'F2' },
        reason: 'it is part of the board work',
        actor: { kind: 'ferret', name: 'lead', ferret: 'lead' },
      });
    });

    it('should lift a card to the top level with --none, and refuse a move that changes nothing', async () => {
      // Arrange
      const { ports, service } = serviceWith([
        boardTask({ id: 'F1', owner: 'lead', parent: { id: 'F2' } }),
        boardTask({ id: 'F2', owner: 'lead' }),
      ]);

      // Act
      const same = await refusal(service.act('F1', action({ action: 'reparent', parent: { id: 'F2' } }), lead));
      await service.act('F1', action({ action: 'reparent', parent: null }), lead);
      const again = await refusal(service.act('F1', action({ action: 'reparent', parent: null }), lead));

      // Assert
      should(stored(ports).parent).be.null();
      should(lastEvent(ports)).match({ type: 'reparented', from: { id: 'F2' }, to: null, reason: null });
      should(again.code).equal('invalid');
      should(same.code).equal('invalid');
    });

    it('should let the human, the owner and an ancestor re-parent', async () => {
      // Arrange
      const human = serviceWith(tasks());
      const ancestor = serviceWith([
        boardTask({ id: 'F1', owner: 'child', askedBy: 'agent' }),
        boardTask({ id: 'F2', owner: 'lead' }),
      ]);

      // Act
      await human.service.act('F1', action({ action: 'reparent', parent: { id: 'F2' } }), owner);
      await ancestor.service.act('F1', action({ action: 'reparent', parent: { id: 'F2' } }), lead);

      // Assert
      should(stored(human.ports).parent).eql({ id: 'F2' });
      should(stored(ancestor.ports).parent).eql({ id: 'F2' });
    });

    it("should refuse the card's worker and a stranger", async () => {
      // Arrange
      const { ports, service } = serviceWith(tasks());

      // Act
      const worker = await refusal(service.act('F1', action({ action: 'reparent', parent: { id: 'F2' } }), child));
      const reader = await refusal(service.act('F1', action({ action: 'reparent', parent: { id: 'F2' } }), stranger));

      // Assert
      should(worker.code).equal('forbidden');
      should(reader.code).equal('forbidden');
      should(stored(ports).parent).be.null();
    });

    it('should refuse a ferret that cannot write the tree it would move the card onto', async () => {
      // Arrange
      const { ports, service } = serviceWith(tasks());

      // Act
      const error = await refusal(service.act('F1', action({ action: 'reparent', parent: { id: 'F3' } }), lead));

      // Assert
      should(error.code).equal('forbidden');
      should(stored(ports).parent).be.null();
    });

    it('should refuse a loop, a missing parent and a card from another machine', async () => {
      // Arrange
      const { service } = serviceWith([
        boardTask({ id: 'F1', owner: 'lead' }),
        boardTask({ id: 'F2', owner: 'lead', parent: { id: 'F1' } }),
      ]);

      // Act
      const loop = await refusal(service.act('F1', action({ action: 'reparent', parent: { id: 'F2' } }), lead));
      const self = await refusal(service.act('F1', action({ action: 'reparent', parent: { id: 'F1' } }), lead));
      const missing = await refusal(service.act('F1', action({ action: 'reparent', parent: { id: 'F99' } }), lead));

      // Assert
      should(loop.code).equal('cycle');
      should(self.code).equal('cycle');
      should(missing.code).equal('not-found');
    });
  });

  it('should refuse a write that would leave the card invalid', async () => {
    // Arrange: a task already at the clarification bound.
    const full = boardTask({
      clarifications: Array.from({ length: 128 }, () => ({
        text: 't',
        source: 's',
        at: NOW,
        by: { kind: 'owner' as const },
      })),
    });

    // Act
    const error = await refusal(
      serviceWith([full]).service.act('F1', action({ action: 'clarify', text: 'one more', source: 'owner' }), lead),
    );

    // Assert
    should(error.code).equal('invalid');
    should(error.message).containEql('clarifications');
  });
});

describe('handing a card to a helper', () => {
  it('should refuse a card dropped after the lead chose it', async () => {
    // Arrange
    const { service, ports } = serviceWith([boardTask({ id: 'F1', owner: 'lead', dropped: { at: NOW, reason: 'x' } })]);

    // Act
    const error = await refusal(service.handOver('F1', 'lead', 'child', LEAD_HELD));

    // Assert
    should(error.code).equal('invalid');
    should(error.message).containEql('is dropped');
    should(ports.store.writes).be.empty();
  });

  it('should still hand the card over, with a warning, when the helper cannot be focused', async () => {
    // Arrange
    const { service, ports } = serviceWith([boardTask({ id: 'F1', owner: 'lead', ask: AGENT_ASK })], {
      focus: new FakeFocus(new Set()),
    });

    // Act
    const handed = await service.handOver('F1', 'lead', 'child', LEAD_HELD);

    // Assert
    should(handed).match({ id: 'F1', assignee: 'child' });
    should(ports.warnings.some(warning => warning.includes('could not focus child'))).be.true();
  });
});

describe('handing a card on after another start changed who holds it', () => {
  it('should refuse a hand-over when only the assignee changed, the lead still owning the card', async () => {
    // Arrange
    const { service, ports } = serviceWith([boardTask({ id: 'F1', owner: 'lead', assignee: 'child-a' })]);

    // Act
    const error = await refusal(service.handOver('F1', 'lead', 'child-b', LEAD_HELD));

    // Assert
    should(error.code).equal('version-conflict');
    should(error.message).equal('&F1 changed hands since you chose it (now held by child-a); nothing was assigned');
    should(ports.store.writes).be.empty();
  });

  it('should refuse a hand-over when only the owner changed', async () => {
    // Arrange
    const { service, ports } = serviceWith([boardTask({ id: 'F1', owner: 'lead-two', assignee: null })]);

    // Act
    const error = await refusal(service.handOver('F1', 'lead-two', 'child', LEAD_HELD));

    // Assert
    should(error.code).equal('version-conflict');
    should(ports.store.writes).be.empty();
  });

  it('should refuse the owner’s start when only the assignee changed, though the owner may always assign', async () => {
    // Arrange
    const { service, ports } = serviceWith([boardTask({ id: 'F1', owner: 'lead', assignee: 'child-a' })]);

    // Act
    const error = await refusal(service.assignForOwner('F1', 'child-b', LEAD_HELD));

    // Assert
    should(error.code).equal('version-conflict');
    should(ports.store.writes).be.empty();
  });

  it('should let the second of two sequential hand-overs through only when the card is held as it was judged', async () => {
    // Arrange
    const { service } = serviceWith([boardTask({ id: 'F1', owner: 'lead', ask: AGENT_ASK })]);

    // Act
    const first = await service.handOver('F1', 'lead', 'child-a', LEAD_HELD);
    const second = await refusal(service.handOver('F1', 'lead', 'child-b', LEAD_HELD));
    const again = await service.handOver('F1', 'lead', 'child-b', { owner: 'lead', assignee: 'child-a' });

    // Assert
    should(first.assignee).equal('child-a');
    should(second.code).equal('version-conflict');
    should(again.assignee).equal('child-b');
  });
});

describe('the owner starting a ferret on a card', () => {
  it('should assign the card to the new ferret as the owner and focus it', async () => {
    // Arrange
    const { service } = serviceWith([boardTask({ id: 'F1', owner: 'lead' })]);

    // Act
    const assigned = await service.assignForOwner('F1', 'child', LEAD_HELD);

    // Assert
    should(assigned).match({ id: 'F1', assignee: 'child' });
  });
});

describe('an assignee handing its card down', () => {
  const parents = new FakeParents({ grandchild: 'child', sibling: 'lead', kid: 'stranger', child: 'lead' });
  const assigned = () => serviceWith([boardTask({ assignee: 'child' })], { parents });
  const handed = (to: string | null) => action({ action: 'assign', assignee: to });

  it('should let the assignee assign it to its own helper and record it as handed down', async () => {
    // Arrange
    const { ports, service } = assigned();

    // Act
    await service.act('F1', handed('grandchild'), child);

    // Assert
    should(stored(ports)).match({ owner: 'lead', assignee: 'grandchild' });
    should(lastEvent(ports)).match({
      type: 'assigned',
      from: 'child',
      to: 'grandchild',
      handedDown: true,
      actor: { kind: 'ferret', name: 'child', ferret: 'child' },
    });
  });

  it('should refuse a sibling, an ancestor, nobody and itself, naming the one write an assignee has', async () => {
    // Arrange
    const { ports, service } = assigned();

    // Act
    const refusals = [
      await refusal(service.act('F1', handed('sibling'), child)),
      await refusal(service.act('F1', handed('lead'), child)),
      await refusal(service.act('F1', handed('worker'), child)),
      await refusal(service.act('F1', handed(null), child)),
      await refusal(service.act('F1', handed('child'), child)),
    ];

    // Assert
    should(refusals.map(error => error.code)).eql(['forbidden', 'forbidden', 'forbidden', 'forbidden', 'forbidden']);
    should(refusals[0]?.message).containEql('its assignee may only hand it down to one of its own helpers');
    should(stored(ports).assignee).equal('child');
  });

  it('should refuse a ferret that is not the assignee, even for its own helper', async () => {
    // Arrange
    const { ports, service } = assigned();

    // Act
    const error = await refusal(service.act('F1', handed('kid'), stranger));

    // Assert
    should(error.code).equal('forbidden');
    should(error.message).not.containEql('hand it down');
    should(stored(ports).assignee).equal('child');
  });

  it('should keep the owner side reassigning without marking it handed down', async () => {
    // Arrange
    const { ports, service } = assigned();

    // Act
    await service.act('F1', handed('grandchild'), lead);

    // Assert
    should(lastEvent(ports)).not.have.property('handedDown');
  });

  it('should hand an existing card down on `fy new --card`, then refuse a sibling and a non-assignee', async () => {
    // Arrange
    const { ports, service } = serviceWith([boardTask({ owner: 'owner-lead', assignee: 'lead', ask: AGENT_ASK })], {
      parents: new FakeParents({ child: 'lead', sibling: 'other' }),
    });

    // Act
    const sibling = await refusal(service.handOver('F1', 'lead', 'sibling', HANDED_DOWN_HELD));
    const outsider = await refusal(service.requireHandOver('F1', 'stranger'));
    await should(service.requireHandOver('F1', 'lead')).be.fulfilled();
    const handedDown = await service.handOver('F1', 'lead', 'child', HANDED_DOWN_HELD);

    // Assert
    should(sibling.code).equal('forbidden');
    should(outsider.code).equal('forbidden');
    should(handedDown).match({ assignee: 'child', owner: 'owner-lead' });
    should(lastEvent(ports)).match({ type: 'assigned', from: 'lead', to: 'child', handedDown: true });
  });
});

describe('reading the board', () => {
  const board = () => [
    boardTask({ id: 'F1', laneId: 'implement' }),
    boardTask({ id: 'F2', laneId: 'closed' }),
    boardTask({ id: 'F3', laneId: 'built' }),
    boardTask({ id: 'F4', projectId: OTHER_PROJECT }),
    boardTask({ id: 'F5', dropped: { reason: 'no', at: NOW } }),
  ];

  it('should read before the machine identity is open', async () => {
    // Act
    const response = await serviceWith(board(), { machineId: () => undefined }).service.board(
      BoardQuerySchema.parse({}),
    );

    // Assert
    should(response.cards.length).equal(3);
  });

  it('should serve one card, and say when it is missing or quarantined', async () => {
    // Arrange
    const store = new MemoryBoardStore([boardTask({ projectId: 'unfiled' })], [{ id: 'F9', reason: 'damaged' }]);
    const { service } = serviceWith([], { store, machineId: () => undefined });

    // Act
    await service.card('F1');
    const missing = await refusal(service.card('F2'));
    const damaged = await refusal(service.card('F9'));

    // Assert
    should(missing.code).equal('not-found');
    should(damaged.message).containEql('quarantined');
  });

  /**
   * One task's read derived the whole board (every task's activity, every ferret's lineage) to show one task:
   * ~140 ms for a 2.8 KB answer. Its neighbourhood alone gives it the same view; Asks is read once for every
   * open task ask, so an ask about this task on another task's ferret's ledger still shows.
   */
  it('should derive one card from its neighbourhood alone and give it the view the whole board gives it', async () => {
    // Arrange
    const tasks = [
      boardTask({ id: 'F0' }),
      boardTask({ id: 'F1', parent: { id: 'F0' } }),
      boardTask({ id: 'F2', parent: { id: 'F1' }, owner: 'child' }),
      boardTask({ id: 'F3', parent: { id: 'F1' }, dropped: { reason: 'superseded', at: NOW } }),
      boardTask({ id: 'F4', owner: 'stranger' }),
    ];
    const ask = { ferret: 'stranger', id: 'A1' };
    const agenda = new TaskAskLinks(
      {
        mentioned: async () => [{ ferret: 'stranger', id: 'A1', cardId: 'F1' }],
      },
      { warn: () => undefined },
    );
    const derived: string[][] = [];
    const deriver = new LivenessActivityDeriver({ sessions: new FakeSessions(), clock: { now: () => NOW } });
    const activity = {
      derive: async (inputs: Parameters<typeof deriver.derive>[0]) => {
        derived.push(inputs.cards.map(each => each.id).sort());
        return await deriver.derive(inputs);
      },
    };
    const { service } = serviceWith(tasks, { asks: agenda, activity });

    // Act
    const one = await service.card('F1');
    const whole = await service.board(BoardQuerySchema.parse({ state: 'all' }));

    // Assert
    should(derived[0]).eql(['F0', 'F1', 'F2']);
    should(one.card.openAsks).eql([ask]);
    should(one.card.activity).equal('idle');
    should(one.card).eql(whole.cards.find(each => each.id === 'F1'));
  });

  it('should walk a loop in parent once when it gathers a neighbourhood', () => {
    // Arrange
    const looped = [boardTask({ id: 'F1', parent: { id: 'F2' } }), boardTask({ id: 'F2', parent: { id: 'F1' } })];

    // Act
    const around = neighbourhoodOf(looped[0] as Task, new BoardIndex(looped, MACHINE));

    // Assert
    should(around.map(each => each.id).sort()).eql(['F1', 'F2']);
  });

  it('should derive a closed card for the sweep only when one ferret is asked for or an open card waits on it', async () => {
    // Arrange
    const tasks = [
      boardTask({ id: 'F1', laneId: 'implement', dependsOn: [{ task: { id: 'F2' }, until: 'shipped' }] }),
      boardTask({ id: 'F2', laneId: 'closed' }),
      boardTask({ id: 'F3', laneId: 'closed', owner: 'stranger' }),
    ];

    // Act
    const open = await serviceWith(tasks).service.sweepBoard();
    const strangers = await serviceWith(tasks).service.sweepBoard(undefined, { ferret: 'stranger' });

    // Assert
    should(open.views.map(view => view.id)).eql(['F1', 'F2']);
    should(strangers.views.map(view => view.id)).eql(['F3']);
  });

  /**
   * The board-scale finding (8,400 tasks, 1,000 open): every 60 s sweep derived a view, read the asks and walked the
   * activity of ALL of them. At 8,400 / 1,000 open the base spent ~8.4x the work of this one on the same sweep.
   */
  it('should read the asks and the activity of the open cards, not of every card the machine ever had', async () => {
    // Arrange
    const closed = Array.from({ length: 3000 }, (_, each) =>
      boardTask({ id: `F${String(each + 100)}`, laneId: 'closed' }),
    );
    const open = Array.from({ length: 20 }, (_, each) =>
      boardTask({ id: `F${String(each + 1)}`, laneId: 'implement' }),
    );
    const asked: number[] = [];
    const asks = {
      asksFor: async (cards: readonly Task[]) => {
        asked.push(cards.length);
        return new Map();
      },
    };
    const derived: number[] = [];
    const activity = {
      derive: async (inputs: Parameters<LivenessActivityDeriver['derive']>[0]) => {
        derived.push(inputs.cards.length);
        return new Map();
      },
    };

    // Act
    const swept = await serviceWith([...closed, ...open], { asks, activity }).service.sweepBoard();

    // Assert
    should(swept.views).have.length(20);
    should(asked).eql([20]);
    should(derived).eql([20]);
  });

  describe('the orphaned cards, one snapshot', () => {
    /** Derives every task as `orphaned` unless it is named, counting each derivation. */
    const orphanedExcept = (named: Readonly<Record<string, 'active' | 'idle'>> = {}) => {
      const derivations: number[] = [];
      const activity = {
        derive: async (inputs: Parameters<LivenessActivityDeriver['derive']>[0]) => {
          derivations.push(inputs.cards.length);
          return new Map(
            inputs.cards.map(each => [
              each.id,
              { lastTouchedAt: null, touchedBy: null, activity: named[each.id] ?? ('orphaned' as const) },
            ]),
          );
        },
      };
      return { activity, derivations };
    };

    it('should list every open orphaned card past one page of 500, from one derivation of activity', async () => {
      // Arrange
      const tasks = Array.from({ length: 620 }, (_, each) =>
        boardTask({ id: `F${String(each + 1)}`, laneId: 'implement' }),
      );
      const { activity, derivations } = orphanedExcept();

      // Act
      const read = await serviceWith(tasks, { activity }).service.orphanedCards();

      // Assert
      should(read.views).have.length(620);
      should(new Set(read.views.map(view => view.id)).size).equal(620);
      should(derivations).eql([620]);
    });

    it('should leave out a card that is active, idle, closed or dropped', async () => {
      // Arrange
      const tasks = [
        boardTask({ id: 'F1', laneId: 'implement' }),
        boardTask({ id: 'F2', laneId: 'implement' }),
        boardTask({ id: 'F3', laneId: 'implement' }),
        boardTask({ id: 'F4', laneId: 'closed' }),
        boardTask({ id: 'F5', laneId: 'implement', dropped: { reason: 'no', at: NOW } }),
      ];
      const { activity } = orphanedExcept({ F2: 'active', F3: 'idle' });

      // Act
      const read = await serviceWith(tasks, { activity }).service.orphanedCards();

      // Assert
      should(read.views.map(view => view.id)).eql(['F1']);
    });
  });
});

describe('what follows a write', () => {});

describe('listing the card ids', () => {
  it('should list every card of every project and state, and nothing but its id', async () => {
    // Arrange
    const store = new MemoryBoardStore([
      boardTask({ id: 'F1' }),
      boardTask({ id: 'F2', projectId: 'other-project' }),
      boardTask({ id: 'F3', dropped: { reason: 'superseded', at: NOW } }),
    ]);
    const { service } = serviceWith([], { store });

    // Act
    const listed = await service.ids();

    // Assert
    should(listed).eql({ ids: ['F1', 'F2', 'F3'] });
  });
});

describe('creating a card for a thread (--thread)', () => {
  const thread = (extra: Partial<AskThread> = {}): AskThread => ({
    raisedBy: 'ferret',
    raisedByFerret: 'lead',
    gate: false,
    notice: false,
    card: null,
    ...extra,
  });
  const linked: { ferret: string; id: string; card: unknown }[] = [];
  const withThread = (item: AskThread | undefined | 'throws', refusing?: string) =>
    serviceWith([], {
      threads: {
        open: async () => {
          if (item === 'throws') throw new Error('unreadable');
          return item;
        },
        link: async (ferret, id, task) => {
          if (refusing !== undefined) return { ok: false, message: refusing };
          linked.push({ ferret, id, card: task });
          return { ok: true };
        },
      },
    });
  const forThread = create({ thread: 'A12', ask: { text: 'look at the badge', source: 'session:lead' } });

  it('only LINKS the thread to the new card, which stays as external as any other', async () => {
    linked.length = 0;
    const { ports, service } = withThread(thread());

    const response = await service.create(forThread, lead);

    should(linked).eql([{ ferret: 'lead', id: 'A12', card: { id: response.card.id, machineId: MACHINE } }]);
    should(stored(ports)).not.have.property('thread');
  });

  it('carries the topic of the thread agenda onto the new task (E3 declared gap)', async () => {
    linked.length = 0;
    const { ports, service } = withThread(thread({ topicId: 'A44' }));

    await service.create(forThread, lead);

    should(stored(ports).topic).eql({ ferret: 'lead', id: 'A44' });
    const none = withThread(thread());
    await none.service.create(forThread, lead);
    should(stored(none.ports).topic).equal(undefined);
  });

  it('refuses a thread already linked to another card, and a link the ledger refuses', async () => {
    const taken = thread({ card: { id: 'F9' } });
    should((await refusal(withThread(taken).service.create(forThread, lead))).message).match(
      /already linked to .*F9.*one thread, one task/,
    );
    should((await refusal(withThread(thread(), 'already linked to F9').service.create(forThread, lead))).message).match(
      /was not linked to the new task, which was created without it: already linked to F9/,
    );
  });

  it('links nothing when the create fails, so no thread points at a card that was never made', async () => {
    linked.length = 0;
    const store = new MemoryBoardStore();
    store.create = async () => {
      throw new Error('the board is unwritable');
    };
    const { service } = serviceWith([], {
      store,
      threads: {
        open: async () => thread(),
        link: async (ferret, id, task) => {
          linked.push({ ferret, id, card: task });
          return { ok: true };
        },
      },
    });

    await should(service.create(forThread, lead)).be.rejectedWith(/unwritable/);
    should(linked).be.empty();
  });

  it('says the card was made when the link is refused after the insert', async () => {
    const { ports, service } = withThread(thread(), 'a race');

    should((await refusal(service.create(forThread, lead))).message).match(/created without it: a race/);
    should(ports.store.cards.size).equal(1);
  });

  it('refuses a caller who is not a ferret', async () => {
    const { service } = withThread(thread());

    should(
      (await refusal(service.create({ ...forThread, assignee: 'worker', projectId: PROJECT }, owner))).message,
    ).match(/not yours to name/);
  });

  it('refuses a thread that is not open on the caller’s agenda, or cannot be read', async () => {
    should((await refusal(withThread(undefined).service.create(forThread, lead))).message).match(
      /not an open ask of yours/,
    );
    should((await refusal(withThread('throws').service.create(forThread, lead))).message).match(
      /not an open ask of yours/,
    );
    should((await refusal(serviceWith([]).service.create(forThread, lead))).message).match(/not an open ask of yours/);
  });

  it('refuses an item the caller did not raise, a gate item and a notice', async () => {
    should((await refusal(withThread(thread({ raisedBy: 'daemon' })).service.create(forThread, lead))).message).match(
      /not an ask you raised/,
    );
    should(
      (await refusal(withThread(thread({ raisedByFerret: 'other' })).service.create(forThread, lead))).message,
    ).match(/not an ask you raised/);
    should((await refusal(withThread(thread({ notice: true })).service.create(forThread, lead))).message).match(
      /not a thread/,
    );
    should((await refusal(withThread(thread({ gate: true })).service.create(forThread, lead))).message).match(
      /not a thread/,
    );
  });
});

describe('what the board writes by itself on one task', () => {
  const idle = boardTask({ id: 'F1', assignee: null, laneId: 'spec' });

  it('should put the ferret that was seen at work on its task, as the daemon, and say so in the history', async () => {
    const { ports, service } = serviceWith([idle]);

    await service.beginWork('F1', 'lead', () => true);

    const now = ports.store.cards.get('F1');
    should(now?.assignee).equal('lead');
    should(now?.history.at(-1)).containEql({ type: 'assigned', from: null, to: 'lead', actor: { kind: 'daemon' } });
  });

  it('should write nothing when somebody was faster, when there is nothing to do, or when the task is gone', async () => {
    const { ports, service } = serviceWith([idle]);
    const asked: (string | null)[] = [];

    await service.beginWork('F1', 'lead', task => {
      asked.push(task.id);
      return false;
    });
    await service.byItself('F1', () => null);
    await service.byItself('F404', task => {
      asked.push(task.id);
      return task;
    });

    should(asked).eql(['F1']);
    should(ports.store.cards.get('F1')).eql(idle);
    should(ports.store.cards.has('F404')).be.false();
  });

  it('should write what the act made of the task it holds', async () => {
    const { ports, service } = serviceWith([idle]);

    await service.byItself('F1', task => ({ ...task, summary: 'seen' }));

    should(ports.store.cards.get('F1')?.summary).equal('seen');
  });
});
