import { describe, it } from 'bun:test';
import {
  type BoardProjectId,
  PrLinkSchema,
  type Task,
  type TaskId,
  MAX_TASK_BRIEF_LENGTH,
  UNFILED_PROJECT_ID,
  workSpecOf,
} from '../../../contract/index.ts';
import should from 'should';
import { WorkService } from '../../../daemon/lib/work/stage-service.ts';
import { triage } from '../work/fixtures.ts';
import { MemoryReviewMarks } from '../../support/review-marks.ts';
import { APPROVED_SPEC } from '../../support/work.ts';
import {
  actorOf,
  askOf,
  BoardService,
  requireValidTask,
  taskFooterLine,
  taskOrigin,
  bornTitle,
  taskTitle,
  type DelegationRequest,
  ownerDelegation,
  FerretTasks,
  type FerretTasksPorts,
} from '../../../daemon/lib/board/index.ts';
import {
  AGENT_ASK,
  boardTask,
  FakeFocus,
  FakeParents,
  FakeProjects,
  LEAD_TASK,
  MemoryBoardStore,
  NOW,
  OTHER_PROJECT,
  PROJECT,
  type ServiceWorld,
  world,
} from './support.ts';

const AT_WORK: Task['work'] = { kind: 'make', stage: 'work', triage: triage() };
const BARE_PROJECT = '33333333-3333-4333-8333-333333333333';
const NAMES: Readonly<Record<string, string>> = {
  [PROJECT]: 'Ferretry',
  [OTHER_PROJECT]: 'Home',
  [BARE_PROJECT]: 'Notes',
  [UNFILED_PROJECT_ID]: 'Unfiled',
};

interface Options {
  readonly cards?: readonly Task[];
  /** Where each session works; absent means PROJECT. */
  readonly projects?: Readonly<Record<string, BoardProjectId>>;
  readonly world?: Partial<ServiceWorld>;
  readonly adoption?: FerretTasksPorts['adoption'];
  /** The boards that are off; absent means every board is on. */
  readonly off?: readonly BoardProjectId[];
  /** The board a child started in each folder works on; absent means PROJECT. */
  readonly folders?: Readonly<Record<string, BoardProjectId>>;
  readonly unreviewed?: FerretTasksPorts['unreviewed'];
  /** Replaces the Work service that starts a task on the quick path. */
  readonly work?: FerretTasksPorts['work'];
  /** What the board says to a ferret (recorded by the test). */
  readonly told?: { ferret: string; message: string; key: string }[];
  /** Replaces what is said to a ferret (a board that cannot reach it). */
  readonly tell?: NonNullable<FerretTasksPorts['tell']>;
  /** Replaces the lookup of a board's name. */
  readonly nameOf?: FerretTasksPorts['projects']['nameOf'];
  /** Which tasks a round passed (absent: the done is never judged against the rounds). */
  readonly reviews?: FerretTasksPorts['reviews'];
  readonly course?: FerretTasksPorts['course'];
  /** Whether the ferret only answered a question. */
  readonly plainAnswer?: FerretTasksPorts['plainAnswer'];
  /** Why the owner's start may not take a task (absent: nobody looks). */
  readonly takenBefore?: FerretTasksPorts['takenBefore'];
  /** Whether Loops is on (absent: on). */
}

const build = (options: Options = {}) => {
  const projectsSource = new FakeProjects(new Map(Object.entries(options.projects ?? {})));
  const focus = new FakeFocus();
  const ports = world({
    store: MemoryBoardStore.ofParts(
      (options.cards ?? []).map(card => (card.ask.text === 'build the board' ? { ...card, ask: AGENT_ASK } : card)),
    ),
    projects: projectsSource,
    focus,
    ...options.world,
  });
  const service = new BoardService(ports);
  const board: FerretTasksPorts['board'] = service;
  const warnings: string[] = [];
  const work = new WorkService(
    {
      store: ports.store,
      clock: ports.clock,
      names: ports.names,
      machineId: ports.machineId,
      serial: ports.serial,
      valid: requireValidTask,
      actorOf: caller => actorOf(caller, ports.names),
      reviews: new MemoryReviewMarks(),
    },
    service,
  );
  const tasksPorts: FerretTasksPorts = {
    board,
    work: options.work ?? work,
    projectBoards: projectsSource,
    starts: { projectForStart: async ({ cwd }) => options.folders?.[cwd] ?? PROJECT },
    switches: {
      isOn: async projectId => !(options.off ?? []).includes(projectId),
      takesStarts: async projectId => !(options.off ?? []).includes(projectId),
    },
    projects: { nameOf: options.nameOf ?? (async projectId => NAMES[projectId] ?? projectId) },
    focus,
    diagnostics: { warn: message => warnings.push(message) },
    bin: 'fy',
    ...(options.tell === undefined ? {} : { tell: options.tell }),
    ...(options.told === undefined || options.tell !== undefined
      ? {}
      : {
          tell: async (ferret: string, message: string, key: string) =>
            void options.told?.push({ ferret, message, key }),
        }),
    ...(options.adoption === undefined ? {} : { adoption: options.adoption }),
    ...(options.reviews === undefined ? {} : { reviews: options.reviews }),
    ...(options.course === undefined ? {} : { course: options.course }),
    ...(options.plainAnswer === undefined ? {} : { plainAnswer: options.plainAnswer }),
    ...(options.unreviewed === undefined ? {} : { unreviewed: options.unreviewed }),
    ...(options.takenBefore === undefined ? {} : { takenBefore: options.takenBefore }),
  };
  return { subject: new FerretTasks(tasksPorts), ports, focus, warnings, work };
};

const stored = (ports: ServiceWorld, id: string): Task => ports.store.cards.get(id) as Task;

describe('what a start card is called and asks', () => {
  it("should take the session's name, else the brief's own title", () => {
    // Act / Assert
    should(taskTitle('board-u7 spawn and signal tasks now please', 'ignored')).equal('board-u7 Spawn and Signal Tasks');
    should(taskTitle(undefined, '# Fix the tunnel credit burst\nmore')).equal('Fix the Tunnel Credit Burst');
    should(taskTitle(undefined, 'You are a ferret.')).match(/^Task [0-9a-z]{4}$/u);
  });

  it('should never title a task born at a start with the ferret’s own name, the callsign the start event carries', () => {
    // Act / Assert: the brief's words, else "New work"
    should(bornTitle('Some of my garden notes have very long titles.')).equal('Some of My Garden Notes');
    should(bornTitle('You are a ferret.')).equal('New work');
    // The ferret's own title (`--name`) comes first, never its callsign.
    should(bornTitle('Some of my garden notes have long titles.', 'Slug length limit')).equal('Slug Length Limit');
  });

  it('should keep the ask verbatim, cut only at the field', () => {
    // Act / Assert
    should(askOf('  exactly this  ', 'owner')).deepEqual({ text: '  exactly this  ', source: 'owner' });
    should(askOf('z'.repeat(MAX_TASK_BRIEF_LENGTH + 1), 'owner').text.length).equal(MAX_TASK_BRIEF_LENGTH);
  });

  it('should name the card and its board in the footer line', () => {
    // Act / Assert
    should(taskFooterLine('F413', 'Ferretry', 'fy')).equal(
      'Your task is &F413 on the Ferretry board; the daemon moves it for you (`fy task note` adds progress).',
    );
    should(taskFooterLine('F413', 'Ferretry', 'fy', { id: 'F85' })).equal(
      'Your task is &F413 on the Ferretry board, under &F85; the daemon moves it for you (`fy task note` adds progress).',
    );
    should(taskFooterLine('F413', undefined, 'ferret')).equal(
      "Your task is &F413 on the project's board; the daemon moves it for you (`ferret task note` adds progress).",
    );
  });
});

describe('a fy new under the owner’s untriaged ask', () => {
  it('should be refused for a lead anchored on it, with the triage command, and for nobody else', async () => {
    // Arrange
    const ask = { text: 'fix the footer link', source: 'owner' };
    const { subject, focus } = build({ cards: [boardTask({ id: 'F1', owner: 'lead', ask })] });
    await focus.setFocus('lead', { id: 'F1' }, 'Footer', { anchor: true });

    // Act / Assert
    should(await subject.newUnderRefusal('lead')).containEql('fy task triage F1 --kind');
    should(await subject.newUnderRefusal('lead')).containEql('fy new --task <other task>');
    should(await subject.newUnderRefusal('lead')).containEql('fy task focus <other task>');
    should(await subject.newUnderRefusal('other')).be.undefined();
  });

  it('should go on for a lead anchored on a task of its own that is already at work, whatever is above it', async () => {
    // Arrange
    const ask = { text: 'fix the footer link', source: 'owner' };
    const { subject, focus } = build({
      cards: [
        boardTask({ id: 'F1', owner: 'lead', ask }),
        boardTask({
          id: 'F2',
          owner: 'lead',
          ask: AGENT_ASK,
          parent: { id: 'F1' },
          work: { kind: 'make', stage: 'work' },
        }),
      ],
    });
    await focus.setFocus('lead', { id: 'F2' }, 'Footer', { anchor: true });

    // Act / Assert
    should(await subject.newUnderRefusal('lead')).be.undefined();
  });

  it('should go on for a lead anchored on a ferret’s own task', async () => {
    // Arrange
    const { subject, focus } = build({ cards: [boardTask({ id: 'F1', owner: 'lead' })] });
    await focus.setFocus('lead', { id: 'F1' }, 'Footer', { anchor: true });

    // Act / Assert
    should(await subject.newUnderRefusal('lead')).be.undefined();
  });
});

describe('a session started with a brief', () => {
  it('should get its own card, asked by the owner, focused, and left in Triage with a note to triage it first (his own ask takes no quick start)', async () => {
    // Arrange
    const { subject, ports, focus } = build();

    // Act
    const opened = await subject.open({ ferret: 'worker', name: 'maelee', brief: 'Move the theme switch' });

    // Assert
    should(opened.notes).have.length(1);
    should(opened.notes[0]).containEql('fy task triage F1 --kind');
    should(opened.triage).equal(opened.notes[0]);
    should(opened.project).equal('Ferretry');
    should(stored(ports, 'F1')).match({
      // The title is the brief's own, never the ferret's name (the start's `name` is its callsign).
      title: 'Move the Theme Switch',
      brief: 'Move the theme switch',
      ask: { text: 'Move the theme switch', source: 'owner (first message)' },
      owner: 'worker',
      assignee: null,
      parent: null,
      laneId: 'new',
      projectId: PROJECT,
      work: { stage: 'triage' },
    });
    should(stored(ports, 'F1').work.triage).be.undefined();
    should(opened.card).match({ id: 'F1', laneId: 'new' });
    should(focus.focused.get('worker')).deepEqual({ id: 'F1' });
  });

  it('should first say that a question reading answers needs no triage, that one to measure is a Discovery, and how work begins', async () => {
    // Arrange
    const { subject } = build();

    // Act
    const { triage: said } = await subject.open({ ferret: 'worker', brief: 'On which day do we get new fruit?' });

    // Assert
    should(said).startWith(
      'A thank you, or a question that reading answers? Just answer here, there is nothing to triage. A question you must measure or try out is a Discovery. Discovery or work? Triage it first: &F1 is not triaged yet',
    );
  });

  describe('a helper a ferret started with no word of a task', () => {
    const start = { ferret: 'child', brief: 'Survey the agenda', parent: 'lead' };
    const under = async (task: Partial<Task>, off: readonly BoardProjectId[] = []) => {
      const rig = build({ off, cards: [boardTask({ id: 'F1', owner: 'lead', ...task })] });
      await rig.focus.setFocus('lead', { id: 'F1' }, 'Work', { anchor: true });
      return { ...rig, opened: await rig.subject.open(start) };
    };

    it('should get a part of the triaged task its lead works on: private, the lead’s, and at work', async () => {
      // Arrange / Act
      const { opened, ports, focus } = await under({ work: AT_WORK });

      // Assert
      should(opened.notes).be.empty();
      should(stored(ports, 'F2')).match({
        ask: { text: 'Survey the agenda', source: 'session:lead' },
        owner: 'lead',
        assignee: 'child',
        parent: { id: 'F1' },
        visibility: 'private',
        work: { kind: 'make', stage: 'work', origin: { kind: 'part', of: 'F1' } },
      });
      should(focus.focused.get('child')).deepEqual({ id: 'F2' });
    });

    it('should get a Discovery while that task waits for its yes: it may read, and change nothing', async () => {
      // Arrange / Act
      const { ports } = await under({ work: { ...AT_WORK, stage: 'spec' } });

      // Assert
      should(stored(ports, 'F2').work).match({ kind: 'find-out', stage: 'work' });
    });

    for (const [what, task, off] of [
      ['nobody triaged', {}, []],
      ['is done', { work: { ...AT_WORK, stage: 'done' } }, []],
      ['failed', { work: { ...AT_WORK, stage: 'failed' } }, []],
      ['was dropped', { work: AT_WORK, dropped: { reason: 'x', at: NOW } }, []],
      ['stands on a board that is off', { work: AT_WORK }, [PROJECT]],
    ] as const) {
      it(`should start with no task, and nobody is told, when that task ${what}`, async () => {
        // Arrange / Act
        const { opened, ports, warnings } = await under(task as Partial<Task>, off);

        // Assert
        should(opened).deepEqual({ notes: [] });
        should([...ports.store.cards.keys()]).deepEqual(['F1']);
        should(warnings).be.empty();
      });
    }

    it('should start with no task when its lead has none in focus', async () => {
      // Arrange
      const { subject, ports } = build();

      // Act / Assert
      should(await subject.open(start)).deepEqual({ notes: [] });
      should(ports.store.cards.size).equal(0);
    });
  });

  it('should swallow the done of a ferret that only answered a question, and keep every other one', async () => {
    // Arrange
    const told: { ferret: string; message: string; key: string }[] = [];
    const plain = build({ told, cards: [boardTask({ id: 'F2', owner: 'lead' })], plainAnswer: async () => true });
    plain.focus.focused.set('lead', { id: 'F2' });

    // Act
    await plain.subject.signalled('lead', 'answered');

    // Assert
    should(told).be.empty();
    should(stored(plain.ports, 'F2').history).have.length(1);
  });

  it('should keep the card it made and say so when the quick start fails', async () => {
    // Arrange
    const { subject, ports, warnings } = build({
      work: {
        quickStart: async () => {
          throw new Error('work store busy');
        },
      },
    });

    // Act
    const opened = await subject.open({ ferret: 'worker', name: 'maelee', brief: 'Move the theme switch' });

    // Assert
    should(opened.card).match({ id: 'F1' });
    should(stored(ports, 'F1').assignee).be.null();
    should(warnings).containEql('could not start &F1 on its quick path: work store busy');
  });

  describe("a ferret's job is never the owner's ask", () => {
    const OWNER_MESSAGE =
      'Review the Insights screenshots for the timezone picker on phone and desktop, light and dark';
    const ownerSaid = { world: { ownerWords: { said: async () => [OWNER_MESSAGE] } } };

    it("should file a fy new no lead was recorded for as the ferrets' own work: private, top level, never person-asked", async () => {
      // Arrange: the boundary took the caller for a person, so the start has no parent and no delegation
      const { subject, ports } = build();

      // Act
      await subject.open({ ferret: 'cordie', brief: 'Read-only review of the screenshots', viaPack: true });

      // Assert
      const made = stored(ports, 'F1');
      should(made.ask).deepEqual({ text: 'Read-only review of the screenshots', source: 'fy new' });
      should(made).match({ askedBy: 'agent', visibility: 'private', parent: null });
      should(taskOrigin(made, { startedByFerret: () => false })).equal('agent');
    });

    it('should keep a fy new card agent-asked and private when its brief quotes the owner, now and after a reboot', async () => {
      // Arrange: the lead is a top-level ferret that talks to the owner, and its brief repeats their message
      const { subject, ports } = build(ownerSaid);
      const { delegation } = await subject.delegate('lead', { brief: OWNER_MESSAGE, name: 'Screenshots' }, true);

      // Act
      await subject.open({ ferret: 'child', brief: OWNER_MESSAGE, parent: 'lead', delegation, viaPack: true });

      // Assert
      should(stored(ports, 'F1')).match({ askedBy: 'agent', visibility: 'private' });
      should(taskOrigin(stored(ports, 'F1'), { startedByFerret: () => false })).equal('agent');
    });

    it("should still make the owner's own New session their ask: public, person-asked", async () => {
      // Arrange
      const { subject, ports } = build(ownerSaid);

      // Act
      await subject.open({ ferret: 'worker', brief: OWNER_MESSAGE });

      // Assert
      should(stored(ports, 'F1').ask.source).equal('owner (first message)');
      should(stored(ports, 'F1')).match({ askedBy: 'person', visibility: 'public' });
    });
  });

  describe('on a board that is off', () => {
    it('should make no card for a start, and say nothing', async () => {
      // Arrange
      const { subject, ports, focus, warnings } = build({ off: [PROJECT] });

      // Act
      const opened = await subject.open({ ferret: 'worker', brief: 'Survey the agenda' });

      // Assert
      should(opened).deepEqual({ notes: [] });
      should([...ports.store.cards.keys()]).deepEqual([]);
      should(focus.focused.get('worker')).be.undefined();
      should(warnings).deepEqual([]);
    });

    it('should make no card for a fy new whose lead holds none, and say how to hand one', async () => {
      // Arrange
      const { subject, ports } = build({ off: [PROJECT] });

      // Act
      const outcome = await subject.delegate('lead', { brief: 'Build it', name: 'Build it' }, true);
      const opened = await subject.open({ ferret: 'child', brief: 'Build it', parent: 'lead' });

      // Assert
      should(outcome).deepEqual({
        notes: [
          'No task was made for the helper: the Ferretry board is off and you hold no task for this work. `fy new --task <id>` hands it one.',
        ],
      });
      should(opened).deepEqual({ notes: [] });
      should([...ports.store.cards.keys()]).deepEqual([]);
    });

    it("should name the lead's board when the child runs elsewhere", async () => {
      // Arrange
      const { subject } = build({ off: [OTHER_PROJECT], projects: { lead: OTHER_PROJECT } });

      // Act
      const outcome = await subject.delegate('lead', { brief: 'Build it', name: 'Build it' }, false);

      // Assert
      should(outcome.delegation).be.undefined();
      should(outcome.notes[0]).startWith('No task was made for the helper: the Home board is off');
    });

    it("should still make the helper's card under the card its lead holds", async () => {
      // Arrange
      const { subject, focus } = build({ off: [PROJECT], cards: [boardTask({ id: 'F1', owner: 'lead' })] });
      focus.anchors.set('lead', { id: 'F1' });

      // Act
      const { delegation } = await subject.delegate('lead', { brief: 'Build it', name: 'Build it' }, true);
      const opened = await subject.open({ ferret: 'child', brief: 'Build it', parent: 'lead', delegation });

      // Assert
      should(delegation).match({ id: 'F2', existing: false, parent: { id: 'F1' } });
      should(opened.card).match({ id: 'F2', owner: 'lead', assignee: 'child' });
    });

    it("should make no card under a card the brief merely names: somebody else's, closed or dropped", async () => {
      // Arrange
      const tasks = [
        boardTask({ id: 'F1', owner: 'stranger' }),
        boardTask({ id: 'F2', owner: 'lead', laneId: 'closed' }),
        boardTask({ id: 'F3', owner: 'lead', dropped: { reason: 'superseded', at: NOW } }),
      ];
      const { subject, ports, focus } = build({ off: [PROJECT], cards: tasks });
      focus.anchors.set('lead', { id: 'F2' });

      // Act
      const outcomes = [];
      for (const brief of ['Fix &F1 for the owner', 'Finish &F2', 'Redo &F3']) {
        outcomes.push(await subject.delegate('lead', { brief, name: 'Build it' }, true));
      }

      // Assert
      for (const outcome of outcomes) {
        should(outcome.notes[0]).startWith('No task was made for the helper: the Ferretry board is off');
      }
      should(ports.store.cards.size).equal(3);
    });

    it("should ask the board a fy new --cwd child will work on, not the lead's", async () => {
      // Arrange: the lead works on Ferretry (on) and holds F1 there; the child runs in a folder whose board is off.
      const { subject, ports, focus } = build({
        off: [OTHER_PROJECT],
        folders: { '/work/other': OTHER_PROJECT },
        cards: [boardTask({ id: 'F1', owner: 'lead' })],
      });

      // Act
      const bare = await subject.delegate('lead', { brief: 'Build it', name: 'Build it' }, false, '/work/other');
      focus.anchors.set('lead', { id: 'F1' });
      const underFerretryTask = await subject.delegate(
        'lead',
        { brief: 'Build it under &F1', name: 'Build it' },
        false,
        '/work/other',
      );

      // Assert
      for (const outcome of [bare, underFerretryTask]) {
        should(outcome.delegation).be.undefined();
        should(outcome.notes[0]).startWith('No task was made for the helper: the Home board is off');
      }
      should(ports.store.cards.size).equal(1);
    });

    it("should make a fy new --cwd card under a card the lead holds on the child's own board", async () => {
      // Arrange
      const { subject } = build({
        off: [OTHER_PROJECT],
        folders: { '/work/other': OTHER_PROJECT },
        cards: [boardTask({ id: 'F1', owner: 'lead', projectId: OTHER_PROJECT, laneId: 'todo' })],
      });

      // Act
      const { delegation } = await subject.delegate(
        'lead',
        { brief: 'Part of &F1', name: 'Build it' },
        false,
        '/work/other',
      );

      // Assert
      should(delegation).match({ id: 'F2', existing: false, parent: { id: 'F1' } });
    });

    it('should make no card when the child lands on a board that is off, whatever the start guessed', async () => {
      // Arrange: the delegation was made for Ferretry, under F1; the child landed on the Home board, which is off.
      const { subject, ports } = build({
        off: [OTHER_PROJECT],
        projects: { child: OTHER_PROJECT },
        cards: [boardTask({ id: 'F1', owner: 'lead' })],
      });
      const delegation = { lead: 'lead', brief: 'Build it', id: 'F2', existing: false, parent: { id: 'F1' } };

      // Act
      const opened = await subject.open({ ferret: 'child', brief: 'Build it', parent: 'lead', delegation });

      // Assert
      should(opened).deepEqual({
        notes: ['No task was made for the helper: the Home board is off and you hold no task on it for this work.'],
      });
      should([...ports.store.cards.keys()]).deepEqual(['F1']);
    });
  });

  describe('the parent of the card a fy new makes', () => {
    const delegate = (subject: FerretTasks, brief: string, extra: Partial<DelegationRequest> = {}) =>
      subject.delegate('lead', { brief, name: 'Build the board store', ...extra }, true);

    it("should put the card under the lead's anchor, owned by the lead and worked by the child", async () => {
      // Arrange
      const { subject, ports, focus } = build({ cards: [boardTask({ id: 'F1', owner: 'lead', laneId: 'implement' })] });
      focus.anchors.set('lead', { id: 'F1' });
      focus.focused.set('lead', { id: 'F1' });

      // Act
      const { delegation } = await delegate(subject, 'Build the board store');
      const opened = await subject.open({
        ferret: 'child',
        brief: 'Build the board store\n\n---\nfooter',
        parent: 'lead',
        delegation,
      });

      // Assert
      should(delegation).deepEqual({
        lead: 'lead',
        brief: 'Build the board store',
        id: 'F2',
        existing: false,
        parent: { id: 'F1' },
        parentFrom: 'focus',
        project: 'Ferretry',
      });
      should(opened.card).match({
        id: 'F2',
        owner: 'lead',
        assignee: 'child',
        parent: { id: 'F1' },
        brief: 'Build the board store',
        ask: { text: 'Build the board store', source: 'session:lead' },
      });
      should(focus.focused.get('child')).deepEqual({ id: 'F2' });
      should(focus.anchors.get('child')).deepEqual({ id: 'F2' });
      should(focus.focused.get('lead')).deepEqual({ id: 'F1' });
      should(stored(ports, 'F2').createdBy).deepEqual({ kind: 'daemon', ferret: 'lead' });
    });

    it("should prefer the card the brief names over the lead's anchor", async () => {
      // Arrange
      const { subject, focus } = build({
        cards: [boardTask({ id: 'F1', owner: 'lead' }), boardTask({ id: 'F138', owner: 'lead' })],
      });
      focus.anchors.set('lead', { id: 'F1' });

      // Act
      const { delegation, notes } = await delegate(subject, 'Your task is &F138. Build the thing; see also &F1.');

      // Assert
      should(delegation).match({ parent: { id: 'F138' }, parentFrom: 'brief' });
      should(notes).be.empty();
    });

    it('should use the anchor when the brief names no card, and when the card it names is gone or dropped', async () => {
      // Arrange
      const { subject, focus } = build({
        cards: [
          boardTask({ id: 'F1', owner: 'lead' }),
          boardTask({ id: 'F7', owner: 'lead', dropped: { at: NOW, reason: 'x' } }),
        ],
      });
      focus.anchors.set('lead', { id: 'F1' });

      // Act
      const plain = await delegate(subject, 'Build the board store');
      const missing = await delegate(subject, 'see &F99 for background');
      const dropped = await delegate(subject, 'see &F7 for background');

      // Assert
      should(plain.delegation).match({ parent: { id: 'F1' }, parentFrom: 'focus' });
      should(missing.delegation).match({ parent: { id: 'F1' }, parentFrom: 'focus' });
      should(dropped.delegation).match({ parent: { id: 'F1' }, parentFrom: 'focus' });
    });

    it('should never use a card the lead merely touched last: no anchor means a top-level card, said once', async () => {
      // Arrange
      const { subject, ports, focus } = build({ cards: [boardTask({ id: 'F1', owner: 'lead' })] });
      focus.focused.set('lead', { id: 'F1' });

      // Act
      const { delegation, notes } = await delegate(subject, 'Build the board store');
      const opened = await subject.open({ ferret: 'child', brief: 'x', parent: 'lead', delegation });

      // Assert
      should(delegation?.parent).be.null();
      should(delegation).not.have.property('parentFrom');
      should(notes).deepEqual([
        "The helper's task has no parent, so it is at the top level of the board: `fy task reparent F2 --parent <id>` moves it, and `fy task focus <id>` (or `--task <id>`) says where your helpers' tasks go next time.",
      ]);
      should(opened.card?.parent).be.null();
      should(stored(ports, 'F2').parent).be.null();
    });

    it('should set an anchor only by choice: a focus, a create or a start does; a note does not', async () => {
      // Arrange
      const { ports, focus } = build({ cards: [boardTask({ id: 'F1', owner: 'lead', assignee: null })] });
      const board = new BoardService({ ...ports, parents: new FakeParents({ child: 'lead' }) });
      const lead = { kind: 'ferret', ferret: 'lead' } as const;

      // Act
      await board.act('F1', { action: 'note', text: 'a thought' }, lead);
      const touched = await focus.anchorOf('lead');
      await board.act('F1', { action: 'focus' }, lead);
      const focused = await focus.anchorOf('lead');

      // Assert
      should(touched).be.null();
      should(focused).deepEqual({ id: 'F1' });
    });
  });

  describe('a fy new that must not twin a card', () => {
    const request = { brief: 'Build the board store', name: 'build the board store!' };

    it("should assign the lead's own open card with the same title instead of making a second", async () => {
      // Arrange
      const { subject, ports, focus } = build({
        cards: [boardTask({ id: 'F5', owner: 'lead', title: 'Build the Board Store', parent: { id: LEAD_TASK } })],
      });

      // Act
      const { delegation, notes } = await subject.delegate('lead', request, true);
      const opened = await subject.open({ ferret: 'child', brief: 'x', parent: 'lead', delegation });

      // Assert
      should(delegation).deepEqual({
        lead: 'lead',
        brief: 'Build the board store',
        id: 'F5',
        existing: true,
        parent: { id: LEAD_TASK },
        held: { owner: 'lead', assignee: null },
        project: 'Ferretry',
      });
      should(notes[0]).startWith('You already had &F5 ("Build the Board Store")');
      should(opened.card).match({ id: 'F5', owner: 'lead', assignee: 'child' });
      should([...ports.store.cards.keys()]).deepEqual(['F5']);
      should(focus.focused.get('child')).deepEqual({ id: 'F5' });
      should(focus.anchors.get('child')).deepEqual({ id: 'F5' });
      should(focus.focused.has('lead')).be.false();
    });

    it("should not reuse a card that is someone else's, already worked, closed, dropped or on another board", async () => {
      // Arrange
      const title = 'Build the Board Store';
      const { subject } = build({
        cards: [
          boardTask({ id: 'F2', owner: 'stranger', title }),
          boardTask({ id: 'F3', owner: 'lead', assignee: 'worker', title }),
          boardTask({ id: 'F4', owner: 'lead', title, laneId: 'closed' }),
          boardTask({ id: 'F5', owner: 'lead', title, dropped: { at: NOW, reason: 'x' } }),
          boardTask({ id: 'F6', owner: 'lead', title, projectId: OTHER_PROJECT, laneId: 'todo' }),
        ],
      });

      // Act
      const { delegation } = await subject.delegate('lead', request, true);

      // Assert
      should(delegation).match({ id: 'F7', existing: false });
    });

    it('should not look for a twin when the child runs in another folder', async () => {
      // Arrange
      const { subject } = build({ cards: [boardTask({ id: 'F5', owner: 'lead', title: 'Build the Board Store' })] });

      // Act
      const { delegation } = await subject.delegate('lead', request, false);

      // Assert
      should(delegation).match({ id: 'F6', existing: false });
    });
  });

  describe('the owner starting a ferret on a card', () => {
    it("should assign the card to the new ferret as the owner's act, keep its owner and parent, and focus and anchor it", async () => {
      // Arrange
      const { subject, ports, focus } = build({
        cards: [
          boardTask({ id: 'F9', owner: 'lead', assignee: 'worker', parent: { id: 'F1' } }),
          boardTask({ id: 'F1', owner: 'lead' }),
        ],
      });
      focus.focused.set('worker', { id: 'F9' });

      // Act
      const delegation = ownerDelegation(stored(ports, 'F9'));
      const opened = await subject.open({ ferret: 'child', brief: 'take over', delegation });

      // Assert
      should(opened.card).match({ id: 'F9', owner: 'lead', assignee: 'child', laneId: 'doing' });
      should(opened.card?.parent).deepEqual({ id: 'F1' });
      should(stored(ports, 'F9').history.find(event => event.type === 'assigned')).match({
        to: 'child',
        actor: { kind: 'owner' },
      });
      should(focus.focused.get('child')).deepEqual({ id: 'F9' });
      should(focus.anchors.get('child')).deepEqual({ id: 'F9' });
      should([...ports.store.cards.keys()].sort()).deepEqual(['F1', 'F9']);
    });

    it('should make no card, and leave the ferret alone, when the card was dropped after the owner chose it', async () => {
      // Arrange
      const { subject, ports } = build({
        cards: [boardTask({ id: 'F9', owner: 'lead', dropped: { at: NOW, reason: 'x' } })],
      });

      // Act
      const opened = await subject.open({
        ferret: 'child',
        brief: 'take over',
        delegation: ownerDelegation(stored(ports, 'F9')),
      });

      // Assert
      should(opened.card).be.undefined();
      should(stored(ports, 'F9').assignee).be.null();
    });
  });
  describe('a fy new --card', () => {
    it("should assign the lead's existing card to the child, keep its owner and parent, and make no second card", async () => {
      // Arrange
      const { subject, ports, focus } = build({
        cards: [
          boardTask({
            id: 'F9',
            owner: 'lead',
            title: 'Something else',
            parent: { id: 'F1' },
          }),
          boardTask({ id: 'F1', owner: 'lead' }),
        ],
      });
      focus.focused.set('lead', { id: 'F1' });

      // Act
      const { delegation, refusal } = await subject.delegate('lead', { brief: 'Build it', card: 'F9' }, true);
      const opened = await subject.open({ ferret: 'child', brief: 'Build it', parent: 'lead', delegation });

      // Assert
      should(refusal).be.undefined();
      should(delegation).match({ id: 'F9', existing: true, parent: { id: 'F1' }, project: 'Ferretry' });
      should(opened.card).match({ id: 'F9', owner: 'lead', assignee: 'child', title: 'Something else' });
      should(stored(ports, 'F9').history.find(event => event.type === 'assigned')).match({ to: 'child' });
      should([...ports.store.cards.keys()].sort()).deepEqual(['F1', 'F9']);
      should(focus.focused.get('child')).deepEqual({ id: 'F9' });
      should(focus.anchors.get('child')).deepEqual({ id: 'F9' });
      should(focus.focused.get('lead')).deepEqual({ id: 'F1' });
    });

    it("should refuse, not start without a card, when the card is missing, dropped or not the lead's to give", async () => {
      // Arrange
      const { subject, ports } = build({
        cards: [
          boardTask({ id: 'F2', owner: 'stranger', assignee: 'stranger' }),
          boardTask({ id: 'F3', owner: 'lead', dropped: { at: NOW, reason: 'x' } }),
        ],
      });

      // Act
      const missing = await subject.delegate('lead', { brief: 'x', card: 'F99' }, true);
      const foreign = await subject.delegate('lead', { brief: 'x', card: 'F2' }, true);
      const dropped = await subject.delegate('lead', { brief: 'x', card: 'F3' }, true);

      // Assert
      should(missing.refusal).match(/no task &F99/u);
      should(foreign.refusal).be.a.String();
      should(dropped.refusal).match(/&F3 is dropped/u);
      should(missing.delegation).be.undefined();
      should(ports.store.writes).be.empty();
    });
  });

  describe('a fy start --card', () => {
    it("should assign the lead's existing card to the new session and journal it, with no second card", async () => {
      // Arrange
      const { subject, ports, focus } = build({
        cards: [boardTask({ id: 'F9', owner: 'lead', title: 'Something else' })],
      });

      // Act
      const { delegation, refusal } = await subject.startOn('lead', 'F9');
      const opened = await subject.open({ ferret: 'child', brief: 'Build it', parent: 'lead', delegation });

      // Assert
      should(refusal).be.undefined();
      should(opened.card).match({ id: 'F9', owner: 'lead', assignee: 'child', title: 'Something else' });
      should(stored(ports, 'F9').history.find(event => event.type === 'assigned')).match({
        from: null,
        to: 'child',
        actor: { kind: 'ferret', name: 'lead', ferret: 'lead' },
      });
      should([...ports.store.cards.keys()]).deepEqual(['F9']);
      should(focus.focused.get('child')).deepEqual({ id: 'F9' });
    });

    it('should refuse a card its caller may not hand down, and write nothing', async () => {
      // Arrange
      const { subject, ports } = build({
        cards: [
          boardTask({ id: 'F2', owner: 'stranger', assignee: 'stranger' }),
          boardTask({ id: 'F3', owner: 'sibling', assignee: 'sibling' }),
        ],
      });

      // Act
      const foreign = await subject.startOn('lead', 'F2');
      const sideways = await subject.startOn('lead', 'F3');
      const missing = await subject.startOn('lead', 'F99');

      // Assert
      should(foreign.delegation).be.undefined();
      should(foreign.refusal).be.a.String();
      should(sideways.delegation).be.undefined();
      should(missing.refusal).match(/no task &F99/u);
      should(ports.store.writes).be.empty();
    });

    it("should let the owner's start take any card that exists, as the owner's act", async () => {
      // Arrange
      const { subject, ports } = build({ cards: [boardTask({ id: 'F9', owner: 'lead' })] });

      // Act
      const { delegation, refusal } = await subject.startOn(undefined, 'F9');
      const missing = await subject.startOn(undefined, 'F99');
      const opened = await subject.open({ ferret: 'child', brief: 'Build it', delegation });

      // Assert
      should(refusal).be.undefined();
      should(delegation).match({ id: 'F9', byOwner: true });
      should(missing.refusal).match(/no task &F99/u);
      should(opened.card).match({ id: 'F9', owner: 'lead', assignee: 'child' });
      should(stored(ports, 'F9').history.find(event => event.type === 'assigned')?.actor).match({ kind: 'owner' });
    });
  });

  it('should take a task from nobody by the owner’s own start, and never ask that of a lead that hands its task down', async () => {
    // Arrange
    const asked: (string | undefined)[][] = [];
    const { subject, ports } = build({
      cards: [boardTask({ id: 'F9', owner: 'lead' })],
      takenBefore: async (id, own) => {
        asked.push([id, own]);
        return own === undefined ? 'Mara has &F9' : undefined;
      },
    });

    // Act
    const refused = await subject.startOn(undefined, 'F9');
    const itsOwn = await subject.startOn(undefined, 'F9', true, 'child');
    const handedDown = await subject.startOn('lead', 'F9');

    // Assert
    should(refused).eql({ refusal: 'Mara has &F9', notes: [] });
    should(itsOwn.delegation).match({ id: 'F9', byOwner: true });
    should(handedDown.delegation).match({ id: 'F9', lead: 'lead' });
    should(asked).eql([
      ['F9', undefined],
      ['F9', 'child'],
    ]);
    should(ports.store.writes).be.empty();
  });

  describe('a fy start --card that cannot be honoured', () => {
    const stopper = () => {
      const stopped: string[] = [];
      return { stopped, stop: async (reason: string) => void stopped.push(reason) };
    };

    it('should refuse a dropped or closed card up front, for a lead and for the owner, and write nothing', async () => {
      // Arrange
      const { subject, ports } = build({
        cards: [
          boardTask({ id: 'F3', owner: 'lead', dropped: { at: NOW, reason: 'superseded' } }),
          boardTask({ id: 'F4', owner: 'lead', laneId: 'closed' }),
        ],
      });

      // Act
      const outcomes = [
        await subject.startOn('lead', 'F3'),
        await subject.startOn('lead', 'F4'),
        await subject.startOn(undefined, 'F3'),
        await subject.startOn(undefined, 'F4'),
      ];

      // Assert
      for (const outcome of outcomes) should(outcome.delegation).be.undefined();
      should(outcomes.map(outcome => outcome.refusal)).match([
        /&F3 is dropped/u,
        /&F4 is done/u,
        /&F3 is dropped/u,
        /&F4 is done/u,
      ]);
      should(ports.store.writes).be.empty();
    });

    it('should refuse a start that is not an ordinary ferret, whatever the card', async () => {
      // Arrange
      const { subject, ports } = build({ cards: [boardTask({ id: 'F9', owner: 'lead' })] });

      // Act
      const byLead = await subject.startOn('lead', 'F9', false);
      const byOwner = await subject.startOn(undefined, 'F9', false);

      // Assert
      should(byLead.delegation).be.undefined();
      should(byLead.refusal).match(/ordinary ferret/u);
      should(byOwner.refusal).match(/ordinary ferret/u);
      should(ports.store.writes).be.empty();
    });

    it('should refuse, not fail, when the board cannot be read', async () => {
      // Arrange
      const store = new MemoryBoardStore([boardTask({ id: 'F9', owner: 'lead' })]);
      store.many = async () => {
        throw new TypeError('the board is unreadable');
      };
      const { subject } = build({ world: { store } });

      // Act
      const outcome = await subject.startOn(undefined, 'F9');

      // Assert
      should(outcome.delegation).be.undefined();
      should(outcome.refusal).match(/the board is unreadable/u);
    });

    it('should hand the card over and stop nothing when it is still open', async () => {
      // Arrange
      const { subject, ports, focus } = build({ cards: [boardTask({ id: 'F9', owner: 'lead' })] });
      const { stopped, stop } = stopper();
      const { delegation } = await subject.startOn('lead', 'F9');

      // Act
      const taken = await subject.takeOver(delegation as NonNullable<typeof delegation>, 'child', stop);

      // Assert
      should(taken.refusal).be.undefined();
      should(taken.opened?.card).match({ id: 'F9', assignee: 'child' });
      should(stopped).be.empty();
      should(focus.focused.get('child')).deepEqual({ id: 'F9' });
      should(stored(ports, 'F9').assignee).equal('child');
    });

    it('should stop the session and leave the card alone when it was dropped after the preflight', async () => {
      // Arrange
      const { subject, ports } = build({ cards: [boardTask({ id: 'F9', owner: 'lead' })] });
      const { stopped, stop } = stopper();
      const { delegation } = await subject.startOn('lead', 'F9');
      ports.store.cards.set(
        'F9',
        boardTask({ id: 'F9', owner: 'lead', dropped: { at: NOW, reason: 'changed course' } }),
      );

      // Act
      const taken = await subject.takeOver(delegation as NonNullable<typeof delegation>, 'child', stop);

      // Assert
      should(taken.opened).be.undefined();
      should(taken.refusal).match(/&F9 could not be handed to the new session: .*&F9 is dropped/u);
      should(stopped).deepEqual([taken.refusal]);
      should(stored(ports, 'F9').assignee).be.null();
      should(ports.store.writes).be.empty();
    });

    it('should stop the session when the owner’s card was closed after the preflight', async () => {
      // Arrange
      const { subject, ports } = build({ cards: [boardTask({ id: 'F9', owner: 'lead' })] });
      const { stopped, stop } = stopper();
      const { delegation } = await subject.startOn(undefined, 'F9');
      ports.store.cards.set('F9', boardTask({ id: 'F9', owner: 'lead', laneId: 'closed' }));

      // Act
      const taken = await subject.takeOver(delegation as NonNullable<typeof delegation>, 'child', stop);

      // Assert
      should(taken.refusal).match(/&F9 is done/u);
      should(stopped).have.length(1);
      should(ports.store.writes).be.empty();
    });

    it('should stop the session when the card was reassigned away from the lead after the preflight', async () => {
      // Arrange
      const { subject, ports } = build({ cards: [boardTask({ id: 'F9', owner: 'lead' })] });
      const { stopped, stop } = stopper();
      const { delegation } = await subject.startOn('lead', 'F9');
      ports.store.cards.set('F9', boardTask({ id: 'F9', owner: 'stranger', assignee: 'stranger' }));

      // Act
      const taken = await subject.takeOver(delegation as NonNullable<typeof delegation>, 'child', stop);

      // Assert
      should(taken.opened).be.undefined();
      should(taken.refusal).be.a.String();
      should(stopped).have.length(1);
      should(stored(ports, 'F9').assignee).equal('stranger');
      should(ports.store.writes).be.empty();
    });

    it('should stop the second of two starts racing for a lead’s card, and keep the first one’s assignment', async () => {
      // Arrange: both starts judge the task while the lead alone holds it.
      const { subject, ports } = build({ cards: [boardTask({ id: 'F9', owner: 'lead' })] });
      const { stopped, stop } = stopper();
      const first = await subject.startOn('lead', 'F9');
      const second = await subject.startOn('lead', 'F9');

      // Act
      const winner = await subject.takeOver(first.delegation as NonNullable<typeof first.delegation>, 'child-a', stop);
      const loser = await subject.takeOver(second.delegation as NonNullable<typeof second.delegation>, 'child-b', stop);

      // Assert
      should(winner.refusal).be.undefined();
      should(loser.opened).be.undefined();
      should(loser.refusal).match(
        /&F9 could not be handed to the new session: .*&F9 changed hands .*nothing was assigned/u,
      );
      should(stopped).deepEqual([loser.refusal]);
      should(stored(ports, 'F9').assignee).equal('child-a');
      should(ports.store.cards.get('F9')?.history.filter(event => event.type === 'assigned')).have.length(1);
    });

    it('should stop the second of two owner starts racing for a card, though the owner may always assign', async () => {
      // Arrange
      const { subject, ports } = build({ cards: [boardTask({ id: 'F9', owner: 'lead' })] });
      const { stopped, stop } = stopper();
      const first = await subject.startOn(undefined, 'F9');
      const second = await subject.startOn(undefined, 'F9');

      // Act
      const winner = await subject.takeOver(first.delegation as NonNullable<typeof first.delegation>, 'child-a', stop);
      const loser = await subject.takeOver(second.delegation as NonNullable<typeof second.delegation>, 'child-b', stop);

      // Assert
      should(winner.refusal).be.undefined();
      should(loser.refusal).match(/&F9 changed hands/u);
      should(stopped).have.length(1);
      should(stored(ports, 'F9').assignee).equal('child-a');
    });

    it('should stop a start when only the assignee changed after the preflight, the lead still owning the card', async () => {
      // Arrange
      const { subject, ports } = build({ cards: [boardTask({ id: 'F9', owner: 'lead' })] });
      const { stopped, stop } = stopper();
      const { delegation } = await subject.startOn('lead', 'F9');
      ports.store.cards.set('F9', boardTask({ id: 'F9', owner: 'lead', assignee: 'other-child' }));

      // Act
      const taken = await subject.takeOver(delegation as NonNullable<typeof delegation>, 'child', stop);

      // Assert
      should(taken.refusal).match(/&F9 changed hands since you chose it \(now held by other-child\)/u);
      should(stopped).have.length(1);
      should(stored(ports, 'F9').assignee).equal('other-child');
      should(ports.store.writes).be.empty();
    });

    it('should stop a start when the owner started it and only the assignee changed after the preflight', async () => {
      // Arrange
      const { subject, ports } = build({ cards: [boardTask({ id: 'F9', owner: 'lead' })] });
      const { stopped, stop } = stopper();
      const { delegation } = await subject.startOn(undefined, 'F9');
      ports.store.cards.set('F9', boardTask({ id: 'F9', owner: 'lead', assignee: 'other-child' }));

      // Act
      const taken = await subject.takeOver(delegation as NonNullable<typeof delegation>, 'child', stop);

      // Assert
      should(taken.refusal).match(/&F9 changed hands/u);
      should(stopped).have.length(1);
      should(stored(ports, 'F9').assignee).equal('other-child');
    });

    it('should start the session, naming no board, when the board’s name cannot be looked up after the card is assigned', async () => {
      // Arrange: the name is read for the preflight, then the lookup fails once the task has been assigned.
      let failing = false;
      const { subject, ports, warnings } = build({
        cards: [boardTask({ id: 'F9', owner: 'lead' })],
        nameOf: async projectId => {
          if (failing) throw new Error('the project registry is unreadable');
          return NAMES[projectId] ?? projectId;
        },
      });
      const { stopped, stop } = stopper();
      const { delegation } = await subject.startOn('lead', 'F9');
      failing = true;

      // Act
      const taken = await subject.takeOver(delegation as NonNullable<typeof delegation>, 'child', stop);

      // Assert
      should(taken.refusal).be.undefined();
      should(taken.opened?.card).match({ id: 'F9', assignee: 'child', laneId: 'doing' });
      should(taken.opened?.project).be.undefined();
      should(stopped).be.empty();
      should(stored(ports, 'F9').assignee).equal('child');
      should(warnings).deepEqual(['could not name the board of &F9: the project registry is unreadable']);
    });

    it('should refuse a delegation that was never judged, rather than assign on a guess', async () => {
      // Arrange
      const { subject, ports } = build({ cards: [boardTask({ id: 'F9', owner: 'lead' })] });
      const { stopped, stop } = stopper();
      const { delegation } = await subject.startOn('lead', 'F9');
      const { held: _held, ...unjudged } = delegation as NonNullable<typeof delegation>;

      // Act
      const taken = await subject.takeOver(unjudged, 'child', stop);

      // Assert
      should(taken.refusal).match(/&F9 was not judged before it was handed over/u);
      should(stopped).have.length(1);
      should(ports.store.writes).be.empty();
    });

    it('should still refuse, and say the stop failed, when the session cannot be stopped', async () => {
      // Arrange
      const { subject, ports, warnings } = build({ cards: [boardTask({ id: 'F9', owner: 'lead' })] });
      const { delegation } = await subject.startOn('lead', 'F9');
      ports.store.cards.set('F9', boardTask({ id: 'F9', owner: 'lead', dropped: { at: NOW, reason: 'x' } }));

      // Act
      const taken = await subject.takeOver(delegation as NonNullable<typeof delegation>, 'child', async () => {
        throw new Error('tmux would not answer');
      });

      // Assert
      should(taken.refusal).be.a.String();
      should(warnings.join('\n')).match(/could not stop child after a refused task: tmux would not answer/u);
    });
  });

  it('should start without a card, and say why, when the card cannot be read', async () => {
    // Arrange
    const store = new MemoryBoardStore([boardTask({ id: 'F9', owner: 'lead' })]);
    store.read = async () => {
      throw new TypeError('the board is unreadable');
    };
    store.get = store.read as never;
    const { subject } = build({ world: { store } });

    // Act
    const outcome = await subject.delegate('lead', { brief: 'x', card: 'F9' }, true);

    // Assert
    should(outcome.delegation).be.undefined();
    should(outcome.refusal).be.undefined();
    should(outcome.notes).deepEqual(['No task was made for the helper: the board is unreadable']);
  });

  it('should say where the card really is when the child runs on another board than the brief said', async () => {
    // Arrange
    const { subject, focus } = build({
      cards: [boardTask({ id: 'F1', owner: 'lead' })],
      projects: { child: OTHER_PROJECT },
    });
    focus.anchors.set('lead', { id: 'F1' });
    const { delegation } = await subject.delegate('lead', { brief: 'x' }, true);

    // Act
    const opened = await subject.open({ ferret: 'child', brief: 'x', parent: 'lead', delegation });

    // Assert
    should(opened.card?.projectId).equal(OTHER_PROJECT);
    should(opened.notes).deepEqual([
      'The brief said &F2 is on the Ferretry board; it is on the Home board, where the helper runs.',
    ]);
  });

  it('should put the card of a start on the Unfiled board on the board of the repository it registers', async () => {
    // Arrange
    const adopted: string[] = [];
    const adoption = (): FerretTasksPorts['adoption'] => ({
      adopt: async ferret => {
        adopted.push(ferret);
        return { projectId: OTHER_PROJECT };
      },
    });
    const fresh = build({ projects: { worker: UNFILED_PROJECT_ID }, adoption: adoption() });

    // Act
    const opened = await fresh.subject.open({ ferret: 'worker', brief: 'write notes' });

    // Assert
    should(adopted).deepEqual(['worker']);
    should(opened.card?.projectId).equal(OTHER_PROJECT);
    should(opened.notes[0]).equal('Home was registered as a project, so the task is on its board.');
    should(opened.notes[1]).containEql('fy task triage F1 --kind');
  });

  it('should keep a start on its board when registering does nothing or fails, and never ask for a filed one', async () => {
    // Arrange
    const asked: string[] = [];
    const recording = (prefix: string): FerretTasksPorts['adoption'] => ({
      adopt: async ferret => {
        asked.push(`${prefix}${ferret}`);
        return null;
      },
    });
    const nothing = build({
      projects: { worker: UNFILED_PROJECT_ID },
      adoption: recording(''),
    });
    const failing = build({
      projects: { worker: UNFILED_PROJECT_ID },
      adoption: { adopt: () => Promise.reject(new Error('registry is damaged')) },
    });
    const filed = build({ adoption: recording('filed:') });

    // Act
    const kept = await nothing.subject.open({ ferret: 'worker', brief: 'x' });
    const fallen = await failing.subject.open({ ferret: 'worker', brief: 'x' });
    const onBoard = await filed.subject.open({ ferret: 'worker', brief: 'x' });

    // Assert
    should([kept.card?.projectId, fallen.card?.projectId, onBoard.card?.projectId]).deepEqual([
      UNFILED_PROJECT_ID,
      UNFILED_PROJECT_ID,
      PROJECT,
    ]);
    should(asked).deepEqual(['worker']);
    should(failing.warnings).containEql('could not register the repository of worker: registry is damaged');
  });

  it('should never fail a start: a board failure is a note', async () => {
    // Arrange
    const { subject, focus, warnings } = build({ world: { machineId: () => undefined } });
    focus.focused.set('lead', { id: 'F1' });

    // Act
    const opened = await subject.open({ ferret: 'worker', brief: 'x' });
    const delegated = await subject.delegate('lead', { brief: 'x' }, true);

    // Assert
    should(opened.card).be.undefined();
    should(opened.notes[0]).startWith('No task was made for worker:');
    should(delegated.delegation).be.undefined();
    should(delegated.notes[0]).startWith('No task was made for the helper:');
    should(warnings).have.length(2);
  });
});

describe("a ferret's done on the board", () => {
  it('should ask about a tiny task that grew also when the done itself could not be written: it is asked only once', async () => {
    const { subject, ports, focus, warnings } = build({
      cards: [boardTask({ id: 'F2', owner: 'lead', assignee: 'child' })],
    });
    focus.focused.set('child', { id: 'F2' });
    const asked: string[] = [];
    Object.assign((subject as unknown as { ports: object }).ports, {
      outgrown: {
        atDone: async () => ({ task: stored(ports, 'F2'), words: 'Is it still tiny?' }),
        say: async (question: { words: string }) => void asked.push(question.words),
      },
      board: { signalDone: async () => await Promise.reject(new Error('the board is busy')) },
    });

    should(await subject.signalled('child', 'shipped it')).equal(null);

    should(asked).eql(['Is it still tiny?']);
    should(warnings).have.length(1);
  });

  it('should say that the board could not be reached, so that its caller tries again, and warn of nothing yet', async () => {
    const { subject, focus, warnings } = build({ cards: [boardTask({ id: 'F2', owner: 'lead', assignee: 'child' })] });
    focus.focused.set('child', { id: 'F2' });
    Object.assign((subject as unknown as { ports: object }).ports, {
      board: { signalDone: async () => await Promise.reject(new Error('the board is busy')) },
    });

    should(await subject.signalled('child', 'shipped it')).eql({ unavailable: 'the board is busy' });
    should(warnings).be.empty();
  });

  it('should start nobody for a done the board missed, whatever it has to say, and write it only while it is still missed', async () => {
    // Arrange: every notice a done can bring, each on a task of its own
    const work = { kind: 'make' as const, stage: 'work' as const, triage: triage({ size: 'small' }) };
    const ask = { text: 'fix the footer link', source: 'owner' };
    const worlds = [
      { cards: [boardTask({ id: 'F2', owner: 'child', ask, askedBy: 'person' })] },
      { cards: [boardTask({ id: 'F2', owner: 'lead', assignee: 'child', work })], unreviewed: async () => ({}) },
      {
        cards: [boardTask({ id: 'F2', owner: 'lead', assignee: 'child', work })],
        course: { hold: async () => ({ why: 'the lid is still painted' }) },
      },
    ];
    for (const given of worlds) {
      for (const [madeUp, start] of [
        [undefined, true],
        [{ still: () => true, wakes: false }, false],
      ] as const) {
        const starts: unknown[] = [];
        const { subject, focus } = build({
          reviews: new MemoryReviewMarks('on'),
          tell: async (_ferret: string, _message: string, _key: string, about: unknown) => void starts.push(about),
          ...given,
        } as never);
        focus.focused.set('child', { id: 'F2' });
        // Act
        await subject.signalled('child', 'shipped it', madeUp);
        // Assert
        should(starts).eql([{ task: 'F2', start }]);
      }
    }
    const { subject, ports, focus } = build({
      cards: [boardTask({ id: 'F2', owner: 'lead', assignee: 'child', work })],
    });
    focus.focused.set('child', { id: 'F2' });
    should(await subject.signalled('child', 'shipped it', { still: () => false, wakes: false })).equal(null);
    should(stored(ports, 'F2').history.map(event => event.type)).not.containEql('note');
  });

  it('should not ask a second time whether a missed done was a plain answer, and pass on that its question wakes nobody', async () => {
    const { subject, ports, focus } = build({ cards: [boardTask({ id: 'F2', owner: 'lead', assignee: 'child' })] });
    focus.focused.set('child', { id: 'F2' });
    const wakes: unknown[] = [];
    Object.assign((subject as unknown as { ports: object }).ports, {
      plainAnswer: async () => true,
      outgrown: {
        atDone: async () => ({ task: stored(ports, 'F2'), words: 'Is it still tiny?' }),
        say: async (_question: object, wake: boolean) => void wakes.push(wake),
      },
    });

    should(await subject.signalled('child', 'shipped it')).equal(null);
    should(wakes).be.empty();
    await subject.signalled('child', 'shipped it', { still: () => true, wakes: false });

    should(wakes).eql([false]);
    should(stored(ports, 'F2').history.map(event => event.type)).containEql('note');
  });

  it('should note it on the card, and tell nobody: the done reaches the lead through fy wait', async () => {
    // Arrange
    const { subject, ports, focus, warnings } = build({
      cards: [boardTask({ id: 'F2', owner: 'lead', assignee: 'child', laneId: 'implement' })],
    });
    focus.focused.set('child', { id: 'F2' });

    // Act
    const outcome = await subject.signalled('child', 'shipped it');

    // Assert
    should(outcome).have.propertyByPath('task', 'id').equal('F2');
    should(stored(ports, 'F2').history.map(event => event.type)).containEql('note');
    should(warnings).be.empty();
  });

  it('should tell the owner of a task of his that is still in Triage and never triaged: its done moves nothing, never silent', async () => {
    // Arrange
    const told: { ferret: string; message: string; key: string }[] = [];
    const ask = { text: 'fix the footer link', source: 'owner' };
    const { subject, focus } = build({
      told,
      cards: [boardTask({ id: 'F2', owner: 'lead', assignee: 'child', ask })],
    });
    focus.focused.set('child', { id: 'F2' });

    // Act
    await subject.signalled('child', 'shipped it');

    // Assert
    should(told).have.length(1);
    should(told[0]?.ferret).equal('lead');
    should(told[0]?.message).containEql('&F2 is still in Triage');
    should(told[0]?.message).containEql('fy task triage F2 --kind');
  });

  it('should tell the owner of a make task at work that no round passed: its done moves nothing, with the one next step', async () => {
    // Arrange
    const told: { ferret: string; message: string; key: string }[] = [];
    const reviews = new MemoryReviewMarks('on');
    const work = { kind: 'make' as const, stage: 'work' as const, triage: triage({ size: 'small' }) };
    const { subject, focus } = build({
      told,
      reviews,
      cards: [boardTask({ id: 'F2', owner: 'lead', assignee: 'child', ask: AGENT_ASK, work })],
    });
    focus.focused.set('child', { id: 'F2' });

    // Act
    await subject.signalled('child', 'shipped it');
    reviews.mode = 'off';
    await subject.signalled('child', 'shipped it again');

    // Assert
    should(told).have.length(1);
    should(told[0]?.key).equal('unreviewed-done-F2-v0-none');
    should(told[0]?.ferret).equal('lead');
    should(told[0]?.message).containEql("child's done leaves &F2 at work: nobody else has looked at &F2 yet");
    should(told[0]?.message).containEql('fy round start F2 --folder <path> --builder <builder-runtime>');
  });

  it('should say what a plugin still holds after a done, once for each reason, and never leave an unreadable one unsaid', async () => {
    // Arrange
    const told: { ferret: string; message: string; key: string }[] = [];
    const answers = [
      async () => ({ why: 'the lid is still painted: wait for it', key: 'run-1' }),
      async () => undefined,
      // The same words of another run are said again: nobody has read them of this one.
      async () => ({ why: 'the lid is still painted: wait for it', key: 'run-2' }),
      async () => {
        throw new Error('down');
      },
    ];
    const { subject, focus } = build({
      told,
      reviews: new MemoryReviewMarks('off'),
      course: { hold: async () => await answers.shift()?.() },
      cards: [
        boardTask({
          id: 'F2',
          owner: 'lead',
          assignee: 'child',
          ask: AGENT_ASK,
          work: { kind: 'make', stage: 'work', triage: triage({ size: 'small' }) },
        }),
      ],
    });
    focus.focused.set('child', { id: 'F2' });

    // Act
    for (const words of ['shipped it', 'again', 'and again', 'and once more']) await subject.signalled('child', words);

    // Assert
    should(told.map(each => each.ferret)).eql(['lead', 'lead', 'lead']);
    should(told[0]?.message).equal("child's done leaves &F2 at work: the lid is still painted: wait for it");
    should(told[1]?.message).equal(told[0]?.message);
    should(told[2]?.message).containEql('whether anything still holds &F2 back cannot be read right now');
    should(told[0]?.key).match(/^held-done-F2-[0-9a-f]{16}$/u);
    should(told[1]?.key).not.equal(told[0]?.key);
  });

  it('should name the finishing command on a done of a planned job that no rounds build, and start its ferret for it', async () => {
    const told: { ferret: string; message: string; start: boolean | undefined }[] = [];
    const work = {
      kind: 'make' as const,
      stage: 'work' as const,
      triage: triage({ size: 'small' }),
      spec: APPROVED_SPEC,
    };
    const { subject, focus, ports } = build({
      tell: async (ferret, message, _key, about) => void told.push({ ferret, message, start: about?.start }),
      reviews: new MemoryReviewMarks('off'),
      cards: [boardTask({ id: 'F2', owner: 'lead', assignee: 'lead', work })],
    });
    focus.focused.set('lead', { id: 'F2' });

    await subject.signalled('lead', 'shipped it');

    should(told).eql([
      {
        ferret: 'lead',
        message:
          'lead\'s done leaves &F2 at work: when it is built and checked, finish it with `fy task stage F2 built --reason "<what you checked>"`',
        start: true,
      },
    ]);
    should(stored(ports, 'F2').work.stage).equal('work');
  });

  it('should say only the hold, not the finishing command, on a done of a planned job somebody still holds', async () => {
    const told: { ferret: string; message: string; key: string }[] = [];
    const work = {
      kind: 'make' as const,
      stage: 'work' as const,
      triage: triage({ size: 'small' }),
      spec: APPROVED_SPEC,
    };
    const { subject, focus } = build({
      told,
      reviews: new MemoryReviewMarks('off'),
      course: { hold: async () => ({ why: 'the lid is still painted: wait for it' }) },
      cards: [boardTask({ id: 'F2', owner: 'lead', assignee: 'lead', work })],
    });
    focus.focused.set('lead', { id: 'F2' });

    await subject.signalled('lead', 'shipped it');

    should(told.map(each => each.message)).eql([
      "lead's done leaves &F2 at work: the lid is still painted: wait for it",
    ]);
  });

  it('should start an ended lead for the next step, and never where the owner is asked about the task instead', async () => {
    const starts: unknown[] = [];
    const work = { kind: 'make' as const, stage: 'work' as const, triage: triage({ size: 'small' }) };
    for (const asked of [{}, { key: '1700000000000' }]) {
      const { subject, focus } = build({
        tell: async (_ferret, _message, _key, about) => void starts.push(about),
        reviews: new MemoryReviewMarks('on'),
        unreviewed: async () => asked,
        cards: [boardTask({ id: 'F2', owner: 'lead', assignee: 'child', ask: AGENT_ASK, work })],
      });
      focus.focused.set('child', { id: 'F2' });
      await subject.signalled('child', 'shipped it');
    }
    should(starts).deepEqual([
      { task: 'F2', start: true },
      { task: 'F2', start: false },
    ]);
  });

  it('should tell the ferret of a tiny, clear task where no review can run to finish it itself, and wake it for that', async () => {
    const told: { ferret: string; message: string; key: string }[] = [];
    const starts: unknown[] = [];
    const reviews = new MemoryReviewMarks('on');
    reviews.noRounds = 'no-git';
    const work = { kind: 'make' as const, stage: 'work' as const, triage: triage({ size: 'tiny' }) };
    const { subject, focus } = build({
      told,
      reviews,
      tell: async (ferret, message, key, about) => {
        told.push({ ferret, message, key });
        starts.push(about);
      },
      // Where nobody is asked (a tiny, clear task), the gate still answers a key of its own for each done.
      unreviewed: async () => ({ key: '1700000000000' }),
      cards: [boardTask({ id: 'F2', owner: 'lead', assignee: 'child', ask: AGENT_ASK, work })],
    });
    focus.focused.set('child', { id: 'F2' });

    await subject.signalled('child', 'shipped it');

    should(told).have.length(1);
    should(told[0]?.message).containEql("child's done leaves &F2 at work: no review can run here and it needs none");
    should(told[0]?.message).containEql('fy task stage F2 built --reason');
    should(starts).deepEqual([{ task: 'F2', start: true }]);
  });

  it('should say nothing of a done on a tiny, clear task that is built already', async () => {
    const told: { ferret: string; message: string; key: string }[] = [];
    const reviews = new MemoryReviewMarks('on');
    reviews.noRounds = 'no-git';
    const work = { kind: 'make' as const, stage: 'built' as const, triage: triage({ size: 'tiny' }) };
    const { subject, focus } = build({
      told,
      reviews,
      cards: [boardTask({ id: 'F2', owner: 'lead', assignee: 'child', ask: AGENT_ASK, work })],
    });
    focus.focused.set('child', { id: 'F2' });

    await subject.signalled('child', 'shipped it');

    should(told.filter(each => each.message.includes('no review can run'))).have.length(0);
  });

  it('should log, and never throw, when nobody can be told that a task was not reviewed', async () => {
    // Arrange
    const { subject, focus, warnings } = build({
      tell: async () => {
        throw new Error('the ferret is gone');
      },
      reviews: new MemoryReviewMarks('on'),
      cards: [
        boardTask({
          id: 'F2',
          owner: 'lead',
          assignee: 'child',
          ask: AGENT_ASK,
          work: { kind: 'make', stage: 'work', triage: triage({ size: 'small' }) },
        }),
      ],
    });
    focus.focused.set('child', { id: 'F2' });

    // Act
    await subject.signalled('child', 'shipped it');

    // Assert
    should(warnings).containEql('could not say that &F2 was not reviewed: the ferret is gone');
  });

  it('should tell the lead of a child held in Triage under his untriaged ask, and nobody when the child is already at work', async () => {
    // Arrange
    const told: { ferret: string; message: string; key: string }[] = [];
    const ask = { text: 'fix the footer link', source: 'owner' };
    const held = build({
      told,
      cards: [
        boardTask({ id: 'F1', owner: 'lead', ask }),
        boardTask({ id: 'F2', owner: 'lead', assignee: 'child', ask: AGENT_ASK, parent: { id: 'F1' } }),
      ],
    });
    held.focus.focused.set('child', { id: 'F2' });
    const running: { ferret: string; message: string; key: string }[] = [];
    const atWork = build({
      told: running,
      cards: [
        boardTask({ id: 'F1', owner: 'lead', ask }),
        boardTask({
          id: 'F2',
          owner: 'lead',
          assignee: 'child',
          ask: AGENT_ASK,
          parent: { id: 'F1' },
          work: { kind: 'make', stage: 'work' },
        }),
      ],
    });
    atWork.focus.focused.set('child', { id: 'F2' });

    // Act
    await held.subject.signalled('child', 'shipped it');
    await atWork.subject.signalled('child', 'shipped it');

    // Assert
    should(told).have.length(1);
    should(told[0]?.message).containEql('&F2 is still in Triage');
    should(told[0]?.message).containEql('fy task triage F1 --kind');
    should(running).be.empty();
  });

  it('should tell the lead how to finish it by stage after the triage: done, not stuck in Doing', async () => {
    // Arrange
    const told: { ferret: string; message: string; key: string }[] = [];
    const ask = { text: 'fix the footer link', source: 'owner' };
    const { subject, focus, ports, work } = build({
      told,
      cards: [boardTask({ id: 'F2', owner: 'lead', assignee: 'child', ask })],
    });
    focus.focused.set('child', { id: 'F2' });

    const lead = { kind: 'ferret', ferret: 'lead' } as const;

    // Act
    await subject.signalled('child', 'shipped it');
    const afterFirst = stored(ports, 'F2').work.stage;
    await work.triage('F2' as TaskId, { triage: triage({ size: 'tiny' }) }, lead);
    const atWork = stored(ports, 'F2').work.stage;
    // The lead does, word by word, what the notice told it: finish the task by stage (never `signal done`).
    await work.move('F2' as TaskId, { stage: 'built' }, lead);
    await work.move('F2' as TaskId, { stage: 'done' }, lead);

    // Assert
    should(told[0]?.ferret).equal('lead');
    should(told[0]?.message).containEql('fy task triage F2 --kind');
    should(told[0]?.message).containEql('fy task stage F2 built');
    should(told[0]?.message).containEql('fy task stage F2 done');
    should(told[0]?.message).containEql('Do not run `fy signal done`');
    should(told[0]?.message).not.containEql('then say done again');
    should(afterFirst).equal('triage');
    should(atWork).equal('work');
    should(stored(ports, 'F2').work.stage).equal('done');
  });

  it('should name no loop as the way on', async () => {
    const said = async (): Promise<string> => {
      const told: { ferret: string; message: string; key: string }[] = [];
      const ask = { text: 'fix the footer link', source: 'owner' };
      const { subject, focus } = build({
        told,
        cards: [boardTask({ id: 'F2', owner: 'lead', assignee: 'child', ask })],
      });
      focus.focused.set('child', { id: 'F2' });
      await subject.signalled('child', 'shipped it');
      return told[0]?.message ?? '';
    };

    const off = await said();
    should(off).containEql('otherwise its plan, a yes, and then build it, run its checks and finish it the same way');
    should(off).not.match(/loop|round/iu);
  });

  it('should tell the lead to wait for the merge, never to close a task whose PR is still open', async () => {
    // Arrange
    const told: { ferret: string; message: string; key: string }[] = [];
    const ask = { text: 'fix the footer link', source: 'owner' };
    const open = PrLinkSchema.parse({
      url: 'https://github.com/kirinnee/ferretry/pull/940',
      number: 940,
      repo: 'kirinnee/ferretry',
      state: 'open',
      draft: false,
      checks: 'pending',
      checksRevision: 'a'.repeat(40),
      mergedAt: null,
      mergeSha: null,
      releasedIn: null,
      polledAt: '2026-12-23T12:00:00.000Z',
    });
    const { subject, focus } = build({
      told,
      cards: [
        boardTask({
          id: 'F2',
          owner: 'lead',
          assignee: 'child',
          ask,
          links: { prs: [open], branch: null, commits: [], docs: [] },
        }),
      ],
    });
    focus.focused.set('child', { id: 'F2' });

    // Act
    await subject.signalled('child', 'shipped it');

    // Assert
    should(told[0]?.message).containEql('its PR is still open: wait for the merge');
    should(told[0]?.message).containEql('fy task stage F2 done');
    should(told[0]?.message).not.containEql('fy task stage F2 built');
  });

  it('should say only "done" for a task that is not a make task and has no PR: there is no built to pass', async () => {
    // Arrange
    const told: { ferret: string; message: string; key: string }[] = [];
    const ask = { text: 'fix the footer link', source: 'owner' };
    const { subject, focus } = build({
      told,
      cards: [boardTask({ id: 'F2', owner: 'lead', assignee: 'child', ask, work: { kind: 'act', stage: 'triage' } })],
    });
    focus.focused.set('child', { id: 'F2' });

    // Act
    await subject.signalled('child', 'shipped it');

    // Assert
    should(told[0]?.message).containEql('fy task stage F2 done');
    should(told[0]?.message).not.containEql('fy task stage F2 built');
  });

  it('should log, and never throw, when the notice itself cannot be sent', async () => {
    // Arrange
    const ask = { text: 'fix the footer link', source: 'owner' };
    const { subject, focus, warnings } = build({
      tell: async () => {
        throw new Error('the ferret is gone');
      },
      cards: [boardTask({ id: 'F2', owner: 'lead', assignee: 'child', ask })],
    });
    focus.focused.set('child', { id: 'F2' });

    // Act
    await subject.signalled('child', 'shipped it');

    // Assert
    should(warnings).containEql('could not say that &F2 is still in Triage: the ferret is gone');
  });

  it('should word it as "say done again" for the ferret that said done itself, and the lead acting on a held child finishes it, not its own ask', async () => {
    // Arrange
    const told: { ferret: string; message: string; key: string }[] = [];
    const ask = { text: 'fix the footer link', source: 'owner' };
    const { subject, focus, ports, work } = build({
      told,
      cards: [
        boardTask({ id: 'F1', owner: 'lead', assignee: 'lead', ask }),
        boardTask({ id: 'F2', owner: 'lead', assignee: 'child', ask: AGENT_ASK, parent: { id: 'F1' } }),
        boardTask({ id: 'F4', owner: 'solo', assignee: 'solo', ask }),
      ],
    });
    focus.focused.set('child', { id: 'F2' });
    focus.focused.set('solo', { id: 'F4' });
    const lead = { kind: 'ferret', ferret: 'lead' } as const;

    // Act
    await subject.signalled('solo', 'shipped it');
    await subject.signalled('child', 'shipped it');
    await work.triage('F1' as TaskId, { triage: triage({ size: 'tiny' }) }, lead);
    await work.move('F2' as TaskId, { stage: 'built' }, lead);
    await work.move('F2' as TaskId, { stage: 'done' }, lead);

    // Assert
    should(told.find(each => each.ferret === 'solo')?.message).containEql('Then say done again (`fy signal done`)');
    should(stored(ports, 'F2').work.stage).equal('done');
    should(stored(ports, 'F1').work.stage).equal('work');
  });

  it('should not tell a task that waits in discovery, plans or with its plan written, and say "needs its spec" to one triaged that has none', async () => {
    // Arrange
    const told: { ferret: string; message: string; key: string }[] = [];
    const ask = { text: 'fix the footer link', source: 'owner' };
    const stages = ['discovery', 'spec', 'plans'] as const;
    const quiet = build({
      told,
      cards: stages.map(stage =>
        boardTask({
          id: `F${stages.indexOf(stage) + 2}`,
          owner: 'lead',
          assignee: stage,
          ask,
          work: {
            ...{ kind: 'make', stage, triage: triage({ size: 'small' }) },
            ...(stage === 'spec' ? { spec: workSpecOf({ version: 1, markdown: '# A plan' }) } : {}),
          },
        }),
      ),
    });
    for (const stage of stages) quiet.focus.focused.set(stage, { id: `F${stages.indexOf(stage) + 2}` });
    const waiting = build({
      told,
      cards: [
        boardTask({
          id: 'F9',
          owner: 'lead',
          assignee: 'child',
          ask,
          work: { kind: 'make', stage: 'triage', triage: triage({ size: 'small' }) },
        }),
      ],
    });
    waiting.focus.focused.set('child', { id: 'F9' });

    // Act
    for (const stage of stages) await quiet.subject.signalled(stage, 'done');
    await waiting.subject.signalled('child', 'done');

    // Assert
    should(told).have.length(1);
    should(told[0]?.message).containEql('needs its spec');
  });

  it('should say nothing about a done on a task that was triaged', async () => {
    // Arrange
    const told: { ferret: string; message: string; key: string }[] = [];
    const { subject, focus } = build({
      told,
      cards: [boardTask({ id: 'F2', owner: 'lead', assignee: 'child', work: AT_WORK })],
    });
    focus.focused.set('child', { id: 'F2' });

    // Act
    await subject.signalled('child', 'shipped it');

    // Assert
    should(told).be.empty();
  });

  it('should never fail the signal: no card or a refused write is only said', async () => {
    // Arrange
    const none = build();
    const refused = build({ cards: [boardTask({ id: 'F1', owner: 'lead' })] });
    refused.focus.focused.set('stranger', { id: 'F1' });

    // Act
    const nothing = await none.subject.signalled('child', 'done');
    const forbidden = await refused.subject.signalled('stranger', 'done');

    // Assert
    should(nothing).be.null();
    should(forbidden).be.null();
    should(refused.warnings[0]).startWith("could not record stranger's done on its task: only");
  });
});
