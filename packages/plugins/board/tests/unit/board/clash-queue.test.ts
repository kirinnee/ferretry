import { describe, it } from 'bun:test';
import {
  type BoardProjectId,
  type Task,
  type TaskActionRequestInput,
  factsOf,
  CardActionRequestSchema,
  CardCreateRequestSchema,
  type LaneSet,
  MAX_BOARD_DEPENDENCIES,
  type PrLink,
  PrLinkSchema,
} from '../../../contract/index.ts';
import should from 'should';
import { FakeLanes } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';
import {
  type BoardCaller,
  BoardError,
  BoardIndex,
  BoardService,
  DEPENDENCY_SECTION,
} from '../../../daemon/lib/board/index.ts';
import {
  CLASH_QUEUED_PREFIX,
  claimsClash,
  normaliseClaim,
  planClashes,
  queueBehindClashes,
  queueHolds,
  settleClashes,
} from '../../../daemon/lib/board/clash-queue.ts';
import { cycleCheck } from '../../../daemon/lib/work/blocks-service.ts';
import {
  boardTask,
  lanes,
  MACHINE,
  MemoryBoardStore,
  NOW,
  OTHER_PROJECT,
  PROJECT,
  type ServiceWorld,
  world,
} from './support.ts';

const ferret = (ferret: string): BoardCaller => ({ kind: 'ferret', ferret });
const lead = ferret('lead');
const child = ferret('child');
const action = (input: TaskActionRequestInput) => CardActionRequestSchema.parse(input);
const laneSets: ReadonlyMap<BoardProjectId, LaneSet> = new Map([[PROJECT as BoardProjectId, lanes()]]);

const serviceWith = (tasks: readonly Task[], overrides: Partial<ServiceWorld> = {}) => {
  const ports = world({ store: new MemoryBoardStore(tasks), ...overrides });
  return { ports, service: new BoardService(ports) };
};
const stored = (ports: ServiceWorld, id = 'F1'): Task => ports.store.cards.get(id) as Task;
const plan = (subject: Task, claimed: readonly string[], tasks: readonly Task[]) =>
  planClashes(subject, claimed, new BoardIndex([subject, ...tasks], MACHINE), laneSets);

describe('claimsClash', () => {
  it('should clash on the same path, however it is spelled', () => {
    should(claimsClash('knip.json', './knip.json')).be.true();
    should(claimsClash('packages/daemon/bin/fyd.ts', 'packages//daemon/bin/fyd.ts')).be.true();
  });

  it('should clash when one claim is a folder the other sits inside', () => {
    should(claimsClash('packages/daemon/', 'packages/daemon/bin/fyd.ts')).be.true();
    should(claimsClash('packages/daemon/bin/fyd.ts', 'packages/daemon')).be.true();
  });

  it('should not clash on a shared prefix that is not a folder boundary', () => {
    should(claimsClash('packages/daemon', 'packages/daemon-x/a.ts')).be.false();
    should(claimsClash('packages/pwa/src/a.ts', 'packages/daemon/src/a.ts')).be.false();
  });

  it('should read the repository root as holding every path', () => {
    should(normaliseClaim('./')).equal('');
    should(normaliseClaim('.')).equal('');
    should(claimsClash('.', 'anything/at/all.ts')).be.true();
  });

  it('should read dot segments inside a path as the path they name', () => {
    should(normaliseClaim('packages/daemon/./src/../src/a.ts')).equal('packages/daemon/src/a.ts');
    should(claimsClash('packages/daemon/./src/a.ts', 'packages/daemon/src/a.ts')).be.true();
    should(normaliseClaim('../outside.ts')).equal('../outside.ts');
    should(claimsClash('../outside.ts', 'outside.ts')).be.false();
  });
});

describe('planClashes', () => {
  it('should queue a claim behind an open card on the same board that claims an overlapping path', () => {
    // Arrange
    const first = boardTask({ id: 'F2', laneId: 'implement', files: ['packages/daemon/'] });

    // Act
    const result = plan(boardTask(), ['packages/daemon/bin/fyd.ts'], [first]);

    // Assert
    should(result.waits).eql([{ card: { id: 'F2' }, ours: 'packages/daemon/bin/fyd.ts', theirs: 'packages/daemon/' }]);
    should(result.unqueued).eql([]);
  });

  it('should count a backlog card, which claimed the area first', () => {
    const result = plan(boardTask(), ['knip.json'], [boardTask({ id: 'F2', laneId: 'todo', files: ['knip.json'] })]);
    should(result.waits.map(wait => wait.card.id)).eql(['F2']);
  });

  it('should skip cards whose work has shipped, dropped cards, and cards on another board', () => {
    // Arrange
    const others = [
      boardTask({ id: 'F2', laneId: 'merged', files: ['knip.json'] }),
      boardTask({ id: 'F3', laneId: 'closed', files: ['knip.json'] }),
      boardTask({ id: 'F4', files: ['knip.json'], dropped: { reason: 'not needed', at: NOW } }),
      boardTask({ id: 'F5', projectId: OTHER_PROJECT as Task['projectId'], files: ['knip.json'] }),
    ];

    // Act
    const result = plan(boardTask(), ['knip.json'], others);

    // Assert
    should(result).eql({ waits: [], unqueued: [] });
  });

  it("should skip the card's ancestors and descendants, which overlap it by design", () => {
    // Arrange
    const parent = boardTask({ id: 'F2', files: ['packages/daemon/'] });
    const subject = boardTask({ parent: { id: 'F2' } });
    const grandchild = boardTask({ id: 'F4', parent: { id: 'F3' }, files: ['packages/daemon/x.ts'] });
    const childTask = boardTask({ id: 'F3', parent: { id: 'F1' }, files: ['packages/daemon/y.ts'] });

    // Act
    const result = plan(subject, ['packages/daemon/z.ts'], [parent, childTask, grandchild]);

    // Assert
    should(result).eql({ waits: [], unqueued: [] });
  });

  it('should skip a card it already depends on, or took out of its queue on purpose', () => {
    // Arrange
    const subject = boardTask({
      dependsOn: [{ task: { id: 'F2' }, until: 'released' }],
      history: [
        { seq: 1, at: NOW, actor: { kind: 'ferret', name: 'lead', ferret: 'lead' }, type: 'created', laneId: 'todo' },
        {
          seq: 2,
          at: NOW,
          actor: { kind: 'ferret', name: 'lead', ferret: 'lead' },
          type: 'undepended',
          task: { id: 'F3' },
          reason: 'F1 goes first',
        },
      ],
    });
    const others = [boardTask({ id: 'F2', files: ['knip.json'] }), boardTask({ id: 'F3', files: ['knip.json'] })];

    // Act
    const result = plan(subject, ['knip.json'], others);

    // Assert
    should(result).eql({ waits: [], unqueued: [] });
  });

  it("should not read removing another machine's card as removing the local card with the same id", () => {
    // Arrange
    const subject = boardTask({
      id: 'F3',
      history: [
        { seq: 1, at: NOW, actor: { kind: 'ferret', name: 'lead', ferret: 'lead' }, type: 'created', laneId: 'todo' },
        {
          seq: 2,
          at: NOW,
          actor: { kind: 'ferret', name: 'lead', ferret: 'lead' },
          type: 'undepended',
          task: { id: 'F2', machineId: 'machine-2' },
          reason: 'that one is elsewhere',
        },
      ],
    });

    // Act
    const result = plan(subject, ['x.ts'], [boardTask({ id: 'F2', laneId: 'implement', files: ['x.ts'] })]);

    // Assert
    should(result.waits.map(wait => wait.card.id)).eql(['F2']);
  });

  it('should report, not add, a clash whose dependency would close a cycle', () => {
    // Arrange
    const other = boardTask({ id: 'F2', files: ['knip.json'], dependsOn: [{ task: { id: 'F1' }, until: 'shipped' }] });

    // Act
    const result = plan(boardTask(), ['knip.json'], [other]);

    // Assert
    should(result.waits).eql([]);
    should(result.unqueued.map(clash => clash.card.id)).eql(['F2']);
    should(result.unqueued[0]?.why).containEql('already waits on this task');
  });

  it('should stop adding at the most dependencies a card may hold', () => {
    // Arrange
    const full = Array.from({ length: MAX_BOARD_DEPENDENCIES }, (_, n) => ({
      task: { id: `F${String(100 + n)}` as Task['id'] },
      until: 'shipped' as const,
    }));
    const subject = boardTask({ dependsOn: full });

    // Act
    const result = plan(subject, ['knip.json'], [boardTask({ id: 'F2', files: ['knip.json'] })]);

    // Assert
    should(result.waits).eql([]);
    should(result.unqueued[0]?.why).containEql('most dependencies');
  });
});

describe('planClashes and a Work task', () => {
  const BUILT = { builtAt: '2026-01-01T00:00:00Z' } as const;
  const claimed = ['knip.json'];
  const other = (block: Parameters<typeof workTask>[0], id: string) => workTask(block, { id, files: claimed });
  const waits = (...tasks: Task[]) => plan(boardTask(), claimed, tasks).waits.map(wait => wait.card.id);

  it('should not queue behind a make task whose build is recorded, whatever lane it is shown in', () => {
    should(
      waits(other({ stage: 'built', milestones: BUILT, proof: { via: 'watch', since: BUILT.builtAt } }, 'F2')),
    ).eql([]);
    should(waits(other({ stage: 'parked', resumeTo: 'built', milestones: BUILT }, 'F3'))).eql([]);
  });

  it('should not queue behind a make task at the built stage (the stage says it was built), and queue behind one still working', () => {
    should(waits(other({ stage: 'built' }, 'F2'))).eql([]);
    should(waits(other({ stage: 'work' }, 'F3'))).eql(['F3']);
  });

  it.each(['failed', 'dropped', 'superseded'] as const)(
    'should not queue behind a make task that ended unbuilt (%s): it will never ship',
    stage => {
      should(waits(other({ stage }, 'F2'))).eql([]);
      should(waits(other({ stage, milestones: BUILT }, 'F3'))).eql([]);
    },
  );

  it('should not queue behind a find-out that is done, and should behind one still working', () => {
    should(waits(other({ kind: 'find-out', stage: 'done' }, 'F2'))).eql([]);
    should(waits(other({ kind: 'find-out', stage: 'work' }, 'F3'))).eql(['F3']);
  });
});

describe('planClashes and merge units', () => {
  const prLink = (number: number): PrLink =>
    PrLinkSchema.parse({
      url: `https://github.com/kirinnee/ferretry/pull/${String(number)}`,
      number,
      repo: 'kirinnee/ferretry',
      state: 'open',
      draft: false,
      checks: 'passing',
      mergedAt: null,
      mergeSha: null,
      releasedIn: null,
      polledAt: NOW,
    });
  const linking = (...prs: PrLink[]): Pick<Task, 'links'> => ({
    links: { prs, branch: null, commits: [], docs: [] },
  });

  it('should never queue a card behind one that ships in the same PR', () => {
    // Arrange
    const subject = boardTask({ id: 'F2', ...linking(prLink(42)) });
    const first = boardTask({ id: 'F1', files: ['knip.json'], ...linking(prLink(42)) });

    // Act
    const result = plan(subject, ['knip.json'], [first]);

    // Assert
    should(result).eql({ waits: [], unqueued: [] });
  });

  it("should queue behind the card whose PR ships a helper's claim, not the helper that closes early", () => {
    // Arrange
    const lead = boardTask({ id: 'F1', laneId: 'implement', ...linking(prLink(42)) });
    const helper = boardTask({ id: 'F2', parent: { id: 'F1' }, files: ['knip.json'] });

    // Act
    const result = plan(boardTask({ id: 'F3' }), ['knip.json'], [lead, helper]);

    // Assert
    should(result.waits).eql([{ card: { id: 'F1' }, via: { id: 'F2' }, ours: 'knip.json', theirs: 'knip.json' }]);
  });

  it("should queue once per shipping card, and not behind the claimer's own lead", () => {
    // Arrange — two helpers of F1 clash with the claimer; the claimer's sibling ships with it.
    const lead = boardTask({ id: 'F1', ...linking(prLink(42)) });
    const helpers = [
      boardTask({ id: 'F2', parent: { id: 'F1' }, files: ['knip.json'] }),
      boardTask({ id: 'F4', parent: { id: 'F1' }, files: ['knip.json'] }),
    ];
    const sibling = boardTask({ id: 'F6', parent: { id: 'F5' }, files: ['knip.json'] });
    const claimerLead = boardTask({ id: 'F5' });
    const subject = boardTask({ id: 'F7', parent: { id: 'F5' } });

    // Act
    const result = plan(subject, ['knip.json'], [lead, ...helpers, claimerLead, sibling]);

    // Assert
    should(result.waits.map(wait => wait.card.id)).eql(['F1']);
  });
});

describe('planClashes across shipping units (review round 2)', () => {
  const prLink = (number: number, state: 'open' | 'merged' = 'open'): PrLink =>
    PrLinkSchema.parse({
      url: `https://github.com/kirinnee/ferretry/pull/${String(number)}`,
      number,
      repo: 'kirinnee/ferretry',
      state,
      draft: false,
      checks: 'passing',
      mergedAt: state === 'merged' ? NOW : null,
      mergeSha: state === 'merged' ? 'a'.repeat(40) : null,
      releasedIn: null,
      polledAt: NOW,
    });
  const linking = (...prs: PrLink[]): Pick<Task, 'links'> => ({
    links: { prs, branch: null, commits: [], docs: [] },
  });

  it("should count a finished helper's claims while its lead's PR is open", () => {
    // Arrange
    const lead = boardTask({ id: 'F1', laneId: 'implement', ...linking(prLink(42)) });
    const helper = boardTask({ id: 'F2', parent: { id: 'F1' }, laneId: 'closed', files: ['knip.json'] });

    // Act
    const result = plan(boardTask({ id: 'F3' }), ['knip.json'], [lead, helper]);

    // Assert
    should(result.waits.map(wait => wait.card.id)).eql(['F1']);
  });

  it('should refuse a wait that would close a cycle between two PRs through their helpers', () => {
    // Arrange — F2 (a helper of F1, PR 42) already waits on F3 (PR 43); F4, a helper of F3, now claims what F2 claims.
    const tasks = [
      boardTask({ id: 'F1', laneId: 'implement', ...linking(prLink(42)) }),
      boardTask({
        id: 'F2',
        parent: { id: 'F1' },
        files: ['x.ts'],
        dependsOn: [{ task: { id: 'F3' }, until: 'shipped' }],
      }),
      boardTask({ id: 'F3', laneId: 'implement', ...linking(prLink(43)) }),
    ];
    const subject = boardTask({ id: 'F4', parent: { id: 'F3' } });

    // Act
    const result = plan(subject, ['x.ts'], tasks);

    // Assert
    should(result.waits).eql([]);
    should(result.unqueued[0]?.why).containEql("PR already waits on this task's PR");
  });

  it('should queue a child with its own PR behind the PR that ships its sibling helper', () => {
    // Arrange
    const lead = boardTask({ id: 'F1', laneId: 'implement', ...linking(prLink(42)) });
    const helper = boardTask({ id: 'F2', parent: { id: 'F1' }, files: ['x.ts'] });
    const subject = boardTask({ id: 'F3', parent: { id: 'F1' }, ...linking(prLink(43)) });

    // Act
    const result = plan(subject, ['x.ts'], [lead, helper]);

    // Assert
    should(result.waits).eql([{ card: { id: 'F1' }, via: { id: 'F2' }, ours: 'x.ts', theirs: 'x.ts' }]);
  });

  it('should still queue two cards that only share an old, merged PR', () => {
    // Arrange
    const first = boardTask({
      id: 'F1',
      laneId: 'implement',
      files: ['x.ts'],
      ...linking(prLink(40, 'merged'), prLink(42)),
    });
    const subject = boardTask({ id: 'F2', ...linking(prLink(40, 'merged'), prLink(43)) });

    // Act
    const result = plan(subject, ['x.ts'], [first]);

    // Assert
    should(result.waits.map(wait => wait.card.id)).eql(['F1']);
  });
});

describe('planClashes and the board service (review round 3)', () => {
  const prLink = (number: number): PrLink =>
    PrLinkSchema.parse({
      url: `https://github.com/kirinnee/ferretry/pull/${String(number)}`,
      number,
      repo: 'kirinnee/ferretry',
      state: 'open',
      draft: false,
      checks: 'passing',
      mergedAt: null,
      mergeSha: null,
      releasedIn: null,
      polledAt: NOW,
    });
  const linking = (...prs: PrLink[]): Pick<Task, 'links'> => ({
    links: { prs, branch: null, commits: [], docs: [] },
  });

  it('should see a cycle through two cards that share one PR', async () => {
    // Arrange — F1 and F2 ship PR 42 together (F2 claimed x.ts long ago); F3 ships PR 43, and PR 42 waits on it (F2's wait, a person's).
    const { ports, service } = serviceWith([
      boardTask({ id: 'F1', laneId: 'implement', ...linking(prLink(42)) }),
      boardTask({
        id: 'F2',
        laneId: 'implement',
        files: ['x.ts'],
        createdAt: '2026-01-01T00:00:00.000Z',
        dependsOn: [{ task: { id: 'F3' }, until: 'shipped' }],
        ...linking(prLink(42)),
      }),
      boardTask({ id: 'F3', laneId: 'implement', ...linking(prLink(43)) }),
    ]);

    // Act — F3 claims x.ts, which F2 holds in PR 42: it would queue behind a PR that already waits on it.
    await service.act('F3', action({ action: 'file', path: 'x.ts' }), lead);

    // Assert
    should(stored(ports, 'F2').dependsOn).eql([{ task: { id: 'F3' }, until: 'shipped' }]);
    should(stored(ports, 'F3').dependsOn).eql([]);
    should(stored(ports, 'F3').history.at(-1)).match({ type: 'note' });
    should((stored(ports, 'F3').history.at(-1) as { text: string }).text).containEql(
      "PR already waits on this task's PR",
    );
  });

  for (const order of ['F2 first', 'F3 first'] as const) {
    it(`should queue behind the lead's PR whatever the store order (${order})`, () => {
      // Arrange — F2 and F3 are helpers of F1 (PR 42) claiming x.ts; F4, under F2, ships its own PR 43.
      const lead = boardTask({ id: 'F1', laneId: 'implement', ...linking(prLink(42)) });
      const f2 = boardTask({ id: 'F2', parent: { id: 'F1' }, files: ['x.ts'] });
      const f3 = boardTask({ id: 'F3', parent: { id: 'F1' }, files: ['x.ts'] });
      const subject = boardTask({ id: 'F4', parent: { id: 'F2' }, ...linking(prLink(43)) });

      // Act
      const result = plan(subject, ['x.ts'], order === 'F2 first' ? [lead, f2, f3] : [lead, f3, f2]);

      // Assert
      should(result.waits.map(wait => wait.card.id)).eql(['F1']);
    });
  }

  it('should queue behind a lead on another board whose lanes this read does not hold', () => {
    // Arrange
    const lead = boardTask({
      id: 'F1',
      projectId: OTHER_PROJECT as Task['projectId'],
      laneId: 'implement',
      ...linking(prLink(42)),
    });
    const helper = boardTask({ id: 'F2', parent: { id: 'F1' }, files: ['x.ts'] });

    // Act
    const result = plan(boardTask({ id: 'F3' }), ['x.ts'], [lead, helper]);

    // Assert
    should(result.waits.map(wait => wait.card.id)).eql(['F1']);
  });
});

describe('queueBehindClashes', () => {
  it("should add the dependency and a note, both the daemon's, for the claiming session", () => {
    // Arrange
    const first = boardTask({ id: 'F2', files: ['knip.json'] });
    const subject = boardTask();

    // Act
    const queued = queueBehindClashes(subject, ['knip.json'], {
      index: new BoardIndex([subject, first], MACHINE),
      laneSets,
      now: NOW,
    });

    // Assert
    should(queued.dependsOn).eql([{ task: { id: 'F2' }, until: 'shipped' }]);
    should(queued.history.slice(1)).eql([
      {
        seq: 2,
        at: NOW,
        actor: { kind: 'daemon' },
        type: 'depended',
        task: { id: 'F2' },
        until: 'shipped',
      },
      {
        seq: 3,
        at: NOW,
        actor: { kind: 'daemon' },
        type: 'note',
        text: `${CLASH_QUEUED_PREFIX} &F2 to merge: both claim knip.json. It can be built now; its PR merges after &F2 ships.`,
      },
    ]);
  });

  it('should leave a card that clashes with nothing unchanged', () => {
    const subject = boardTask();
    const queued = queueBehindClashes(subject, ['knip.json'], {
      index: new BoardIndex([subject], MACHINE),
      laneSets,
      now: NOW,
    });
    should(queued).equal(subject);
  });
});

describe('the board service queues clashing claims', () => {
  it('should queue a card behind an open card when its file claim clashes, inside the dependency section', async () => {
    // Arrange
    const { ports, service } = serviceWith([
      boardTask({ laneId: 'implement' }),
      boardTask({
        id: 'F2',
        laneId: 'implement',
        files: ['packages/protocol/src/lib/daemon-features.ts'],
        createdAt: '2026-01-01T00:00:00.000Z',
      }),
    ]);

    // Act
    const response = await service.act(
      'F1',
      action({ action: 'file', path: 'packages/protocol/src/lib/daemon-features.ts' }),
      lead,
    );

    // Assert
    should(stored(ports).files).eql(['packages/protocol/src/lib/daemon-features.ts']);
    should(stored(ports).dependsOn).eql([{ task: { id: 'F2' }, until: 'shipped' }]);
    should(response.card.blockedBy).eql([{ id: 'F2' }]);
    should(ports.sections).eql([DEPENDENCY_SECTION]);
  });

  it('should queue nothing on a release, and settle it inside the dependency section (a release moves the order)', async () => {
    // Arrange
    const { ports, service } = serviceWith([
      boardTask({ files: ['knip.json'] }),
      boardTask({ id: 'F2', files: ['knip.json'] }),
    ]);

    // Act
    await service.act('F1', action({ action: 'file', path: 'knip.json', release: true }), lead);

    // Assert
    should(stored(ports).dependsOn).eql([]);
    should(ports.sections).eql([DEPENDENCY_SECTION]);
  });

  it('should queue a card created with claims behind the open card that claimed first', async () => {
    // Arrange
    const { ports, service } = serviceWith([boardTask({ id: 'F1', files: ['packages/daemon/bin/fyd.ts'] })]);

    // Act
    const response = await service.create(
      CardCreateRequestSchema.parse({
        kind: 'feature',
        title: 'Wire a plugin',
        ask: { text: 'wire it', source: 'owner' },
        files: ['packages/daemon/bin/'],
      }),
      lead,
    );

    // Assert
    should(response.card.id).equal('F2');
    should(response.card.dependsOn).eql([{ task: { id: 'F1' }, until: 'shipped' }]);
    should(response.card.blockedBy).eql([{ id: 'F1' }]);
    should(stored(ports, 'F2').history.at(-1)).match({ type: 'note', actor: { kind: 'daemon' } });
    should(ports.sections).eql([DEPENDENCY_SECTION]);
  });

  it('should create a card without claims outside the dependency section', async () => {
    const { ports, service } = serviceWith([boardTask({ files: ['knip.json'] })]);
    await service.create(
      CardCreateRequestSchema.parse({ kind: 'feature', title: 'Other', ask: { text: 'x', source: 'owner' } }),
      lead,
    );
    should(ports.sections).eql([]);
  });

  it('should name the cards it could not read when it answers the merge gate', async () => {
    // Arrange
    const ports = world({ store: new MemoryBoardStore([boardTask()], [{ id: 'F9', reason: 'torn file' }]) });

    // Act
    const answer = await new BoardService(ports).mergeGate('https://github.com/kirinnee/ferretry/pull/42');

    // Assert
    should(answer.unreadable).eql(['F9']);
  });

  it('should read the project repo order for a card across repos, and make the later repo PR wait', async () => {
    // Arrange — one card, PRs in two repos; the project merges zinc before argon.
    const link = (repo: string, number: number): PrLink =>
      PrLinkSchema.parse({
        url: `https://github.com/${repo}/pull/${String(number)}`,
        number,
        repo,
        state: 'open',
        draft: false,
        checks: 'passing',
        mergedAt: null,
        mergeSha: null,
        releasedIn: null,
        polledAt: NOW,
      });
    const card = boardTask({
      id: 'F20',
      links: { prs: [link('o/argon', 7), link('o/zinc', 42)], branch: null, commits: [], docs: [] },
    });
    const ports = world({
      store: new MemoryBoardStore([card, boardTask({ id: 'F21', laneId: 'todo' })]),
      lanes: new FakeLanes(undefined, undefined, new Map([[PROJECT, ['o/zinc', 'o/argon']]])),
    });

    // Act
    const answer = await new BoardService(ports).mergeGate('https://github.com/o/argon/pull/7');

    // Assert
    should(answer.repoWaits).eql([
      { card: { id: 'F20' }, pr: 'https://github.com/o/argon/pull/7', first: 'https://github.com/o/zinc/pull/42' },
    ]);
  });

  it('should bring the stack of the merge unit in line before it answers, and read the board again after', async () => {
    // Arrange: one card links the PR; the keeper's write lands in the store between the two reads
    const pr = PrLinkSchema.parse({
      url: 'https://github.com/o/r/pull/9',
      number: 9,
      repo: 'o/r',
      state: 'open',
      draft: false,
      checks: 'passing',
      mergedAt: null,
      mergeSha: null,
      releasedIn: null,
      polledAt: NOW,
    });
    const store = new MemoryBoardStore([
      boardTask({ id: 'F30', links: { prs: [pr], branch: null, commits: [], docs: [] } }),
    ]);
    const reconciled: string[] = [];
    const ports = world({
      store,
      stack: {
        reconcile: async id => {
          reconciled.push(id);
          await store.write(id, async current => ({
            task: { ...(current as Task), title: 'reconciled' },
            result: null,
          }));
        },
      },
    });

    // Act
    const answer = await new BoardService(ports).mergeGate(pr.url);

    // Assert
    should(reconciled).eql(['F30']);
    should(answer.unit).eql([{ id: 'F30' }]);
  });

  it('should reconcile nothing when no task links the PR', async () => {
    // Arrange
    const reconciled: string[] = [];
    const ports = world({
      store: new MemoryBoardStore([boardTask()]),
      stack: {
        reconcile: async id => {
          reconciled.push(id);
        },
      },
    });

    // Act
    const answer = await new BoardService(ports).mergeGate('https://github.com/o/r/pull/77');

    // Assert
    should(answer.unit).eql([]);
    should(reconciled).eql([]);
  });

  it('should refuse a merge gate for something that is not a PR URL', async () => {
    const { service } = serviceWith([]);
    const refused = await service.mergeGate('F12').then(
      () => undefined,
      (error: unknown) => error,
    );
    should((refused as BoardError).code).equal('invalid');
  });

  it('should let a helper claim files on the card it holds, and on no other', async () => {
    // Arrange
    const helpers = {
      leadOf: async (id: string) => (id === 'child' ? 'lead' : undefined),
      addressOf: async (id: string) => id,
    };
    const { ports, service } = serviceWith([boardTask({ assignee: 'child' }), boardTask({ id: 'F2' })], { helpers });

    // Act
    await service.act('F1', action({ action: 'file', path: 'knip.json' }), child);
    const refused = await service.act('F2', action({ action: 'file', path: 'knip.json' }), child).then(
      () => undefined,
      (error: unknown) => error,
    );

    // Assert
    should(stored(ports).files).eql(['knip.json']);
    should(refused).be.instanceOf(BoardError);
    should((refused as BoardError).code).equal('forbidden');
  });
});

// 3487 round 5: the one invariant — every wait the merge gate derives from the claims is a stored row (`settleClashes`).
describe('the clash queue in the gate order, and settling it (3487 round 5)', () => {
  const EARLY = '2026-01-01T00:00:00.000Z';
  const LATE = '2026-12-01T00:00:00.000Z';
  const board = (...tasks: Task[]) => ({ index: new BoardIndex(tasks, MACHINE), laneSets, now: NOW });
  const linkedPr = (number: number): Task['links'] => ({
    prs: [
      {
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
      },
    ],
    branch: null,
    commits: [],
    docs: [],
  });
  const waitsOf = (task: Task) => task.dependsOn.map(each => [each.task.id, each.until]);
  const notes = (task: Task) => task.history.flatMap(event => (event.type === 'note' ? [event.text] : []));

  it('should queue behind the unit that claimed first, and never behind one that claimed after', () => {
    const early = boardTask({ id: 'F2', files: ['x.ts'], createdAt: EARLY });
    const late = boardTask({ id: 'F3', files: ['x.ts'], createdAt: LATE });

    should(plan(late, ['x.ts'], [early]).waits.map(wait => wait.card.id)).eql(['F2']);
    should(plan(early, ['x.ts'], [late])).eql({ waits: [], unqueued: [] });
  });

  it('should write the claim wait over a row the target already freed, keeping a block that still holds or was overridden', () => {
    const early = boardTask({ id: 'F2', files: ['x.ts'], createdAt: EARLY });
    const freed = boardTask({
      id: 'F3',
      files: ['x.ts'],
      createdAt: LATE,
      dependsOn: [{ task: { id: 'F2' }, until: 'shipped', freedAt: NOW }],
    });
    const holding = boardTask({
      id: 'F4',
      files: ['x.ts'],
      createdAt: LATE,
      dependsOn: [{ task: { id: 'F2' }, until: 'decision' }],
    });
    const overridden = boardTask({
      id: 'F5',
      files: ['x.ts'],
      createdAt: LATE,
      dependsOn: [{ task: { id: 'F2' }, until: 'decision', override: { by: 'owner', reason: 'go', at: NOW } }],
    });

    const settled = settleClashes(freed, board(early, freed));

    should(waitsOf(settled)).eql([['F2', 'shipped']]);
    should(settled.dependsOn[0]).not.have.property('freedAt');
    should(settleClashes(holding, board(early, holding))).equal(holding);
    // An override of a non-ship wait freed that one dependency only: the claim wait replaces it (the clash still holds)
    const replaced = settleClashes(overridden, board(early, overridden));
    should(waitsOf(replaced)).eql([['F2', 'shipped']]);
    should(replaced.dependsOn[0]).not.have.property('override');
  });

  it('should keep an overridden SHIP wait as the waiver it is, and write no claim wait over it', () => {
    const early = boardTask({ id: 'F2', files: ['x.ts'], createdAt: EARLY });
    const waived = boardTask({
      id: 'F3',
      files: ['x.ts'],
      createdAt: LATE,
      dependsOn: [{ task: { id: 'F2' }, until: 'shipped', override: { by: 'owner', reason: 'go', at: NOW } }],
    });

    should(settleClashes(waived, board(early, waived))).equal(waived);
  });

  it("should queue behind a child unit when the clash is an umbrella lead's claim, never behind the lead's own unit", () => {
    // F3 is a PR-free umbrella over F1 (PR 41) and claimed dir/ first; the gate holds a later claimant behind F1's PR
    const umbrella = boardTask({ id: 'F3', files: ['dir/'], createdAt: EARLY });
    const underneath = boardTask({ id: 'F1', parent: { id: 'F3' }, links: linkedPr(41), createdAt: EARLY });
    const subject = boardTask({ id: 'F4', links: linkedPr(43), createdAt: LATE });

    const answer = plan(subject, ['dir/'], [umbrella, underneath]);

    should(answer.waits.map(wait => [wait.card.id, wait.via?.id])).eql([['F1', 'F3']]);
  });

  it('should say a clash it cannot queue once, however many writes meet it again', () => {
    // F2 waits on F1 by a person's wait, and F1 claims what F2 claimed first: queueing F1 behind F2 would be a loop
    const holder = boardTask({
      id: 'F2',
      files: ['x.ts'],
      createdAt: EARLY,
      dependsOn: [{ task: { id: 'F1' }, until: 'shipped' }],
    });
    const subject = boardTask({ id: 'F1', files: ['x.ts'], createdAt: LATE });

    const once = settleClashes(subject, board(subject, holder));
    const twice = settleClashes(once, board(once, holder));

    should(notes(once)).have.length(1);
    should(notes(once)[0]).containEql('was not queued');
    should(twice).equal(once);
  });

  it('should judge the task as the write left it, whether or not the board already holds it', () => {
    const early = boardTask({ id: 'F2', files: ['x.ts'], createdAt: EARLY });
    const known = boardTask({ id: 'F3', createdAt: LATE });
    const claimed = { ...known, files: ['x.ts'] };

    should(waitsOf(settleClashes(claimed, board(early, known)))).eql([['F2', 'shipped']]);
    should(waitsOf(settleClashes(claimed, board(early)))).eql([['F2', 'shipped']]);
  });

  it('should take out a claim wait the claims no longer ask for, as a retirement and not a waiver', () => {
    // F3 queued behind F2 for x.ts; F2 has since released it
    const early = boardTask({ id: 'F2', files: ['x.ts'], createdAt: EARLY });
    const subject = boardTask({ id: 'F3', files: ['x.ts'], createdAt: LATE });
    const queued = settleClashes(subject, board(early, subject));
    should(waitsOf(queued)).eql([['F2', 'shipped']]);
    const moved = { ...early, files: ['y.ts'] };

    const settled = settleClashes(queued, board(moved, queued));

    should(settled.dependsOn).eql([]);
    should(settled.history.at(-1)).match({ type: 'undepended', actor: { kind: 'daemon' }, task: { id: 'F2' } });
    should(factsOf(settled).released).eql([]);
    should(factsOf(settled).claimWaits).eql([]);
  });

  it("should keep a claim wait still asked for, one whose target already shipped, a person's own wait, and a remote one", () => {
    const early = boardTask({ id: 'F2', files: ['x.ts'], createdAt: EARLY });
    const subject = boardTask({ id: 'F3', files: ['x.ts'], createdAt: LATE });
    const queued = settleClashes(subject, board(early, subject));
    const shipped = { ...early, files: ['y.ts'], laneId: 'merged' };
    const personal = boardTask({
      id: 'F4',
      files: ['x.ts'],
      createdAt: LATE,
      dependsOn: [
        { task: { id: 'F2' }, until: 'decision' },
        { task: { id: 'F9', machineId: 'elsewhere' }, until: 'shipped' },
      ],
    });

    should(settleClashes(queued, board(early, queued))).equal(queued);
    should(settleClashes(queued, board(shipped, queued))).equal(queued);
    should(settleClashes(personal, board(early, personal))).equal(personal);
  });

  it('should hold a task behind a target only while the queue would', () => {
    const early = boardTask({ id: 'F2', files: ['x.ts'], createdAt: EARLY });
    const late = boardTask({ id: 'F3', files: ['x.ts'], createdAt: LATE });
    const apart = boardTask({ id: 'F4', files: ['y.ts'], createdAt: LATE });

    should(queueHolds(late, early, board(early, late))).be.true();
    should(queueHolds(early, late, board(early, late))).be.false();
    should(queueHolds(apart, early, board(early, apart))).be.false();
  });
});

describe('a write settles every task whose waits it reaches (3487 round 5)', () => {
  const EARLY = '2026-01-01T00:00:00.000Z';
  const LATE = '2026-12-01T00:00:00.000Z';

  it('should queue another task that now clashes, in its own daemon write, when a claim lands', async () => {
    // Arrange: F3 holds x.ts after F2 but was never queued (it claimed before the queue existed); F1 claims something else
    const { ports, service } = serviceWith([
      boardTask({ id: 'F1' }),
      boardTask({ id: 'F2', files: ['x.ts'], createdAt: EARLY }),
      boardTask({ id: 'F3', files: ['x.ts'], createdAt: LATE }),
    ]);

    // Act
    await service.act('F1', action({ action: 'file', path: 'y.ts' }), lead);

    // Assert: F3 now waits on F2, by the daemon, and F1 (which clashes with nothing) is unchanged
    should(stored(ports, 'F3').dependsOn).eql([{ task: { id: 'F2' }, until: 'shipped' }]);
    should(stored(ports, 'F3').history.at(-2)).match({ type: 'depended', actor: { kind: 'daemon' } });
    should(stored(ports, 'F1').dependsOn).eql([]);
    should(ports.sections).eql([DEPENDENCY_SECTION]);
  });

  it('should stop when a neighbour was settled by the time its write was judged', async () => {
    // Arrange: the board read says F3 needs settling; the store already holds it settled
    class Racy extends MemoryBoardStore {
      stale: Task | undefined;
      override async read(scope?: Parameters<MemoryBoardStore['read']>[0]) {
        const snapshot = await super.read(scope);
        const stale = this.stale;
        return stale === undefined
          ? snapshot
          : { ...snapshot, cards: snapshot.cards.map(card => (card.id === stale.id ? stale : card)) };
      }
    }
    const early = boardTask({ id: 'F2', files: ['x.ts'], createdAt: EARLY });
    const bare = boardTask({ id: 'F3', files: ['x.ts'], createdAt: LATE });
    const settled = settleClashes(bare, {
      index: new BoardIndex([early, bare], MACHINE),
      laneSets,
      now: NOW,
    });
    const store = new Racy([boardTask({ id: 'F1' }), early, settled]);
    store.stale = bare;
    const { service } = serviceWith([], { store });

    // Act
    await service.act('F1', action({ action: 'file', path: 'y.ts' }), lead);

    // Assert: nothing was written for F3 beyond what it already held
    should(store.cards.get('F3' as never)).equal(settled);
  });
});

// 3492 round 8 (Opus): the claim queue is the third writer of edges, so it reads the same effective graph as `depend`.
describe('planClashes reads the cycle rule through one view (round 9)', () => {
  it('should build the graph view ONCE per call and ask it for every clash, however many claimants there are', () => {
    // Arrange: ten earlier claimants of one file, and a subject that claims it last.
    const earlier = Array.from({ length: 10 }, (_, n) =>
      boardTask({
        id: `F${String(n + 1)}` as Task['id'],
        files: ['shared.ts'],
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString(),
      }),
    );
    const subject = boardTask({
      id: 'F99',
      files: ['shared.ts'],
      createdAt: new Date(Date.UTC(2026, 0, 2)).toISOString(),
    });
    let built = 0;
    let asked = 0;
    const counting = (board: BoardIndex) => {
      built += 1;
      const check = cycleCheck(board);
      return (from: Task['id'], to: Parameters<typeof check>[1]) => {
        asked += 1;
        return check(from, to);
      };
    };

    // Act
    const result = planClashes(
      subject,
      ['shared.ts'],
      new BoardIndex([subject, ...earlier], MACHINE),
      laneSets,
      counting,
    );

    // Assert
    should(result.waits.length).equal(10);
    should(built).equal(1);
    should(asked).equal(10);
  });
});

describe('planClashes and a recorded Work hold (one cycle rule)', () => {
  const NO_EDGE = { files: ['knip.json'] };
  const prOf = (number: number): PrLink =>
    PrLinkSchema.parse({
      url: `https://github.com/kirinnee/ferretry/pull/${String(number)}`,
      number,
      repo: 'kirinnee/ferretry',
      state: 'open',
      draft: false,
      checks: 'passing',
      mergedAt: null,
      mergeSha: null,
      releasedIn: null,
      polledAt: NOW,
    });
  const linked = (...prs: PrLink[]): Pick<Task, 'links'> => ({ links: { prs, branch: null, commits: [], docs: [] } });

  it('should report, not add, a wait that closes a loop through a mitigation whose visible wait was undepended', () => {
    // Arrange: F1 (emergency, at triage) made mitigation F2, now under another parent; F2 waits on F3; F3 claims after F1.
    const f1 = workTask({ kind: 'make', stage: 'triage', emergency: true, made: ['F2'] }, { id: 'F1', ...NO_EDGE });
    const f2 = workTask(
      { kind: 'act', stage: 'spec', emergency: true, origin: { kind: 'mitigation', of: 'F1' } },
      { id: 'F2', parent: null, dependsOn: [{ task: { id: 'F3' }, until: 'shipped' }] },
    );
    const f3 = boardTask({ id: 'F3', laneId: 'todo' });

    // Act
    const result = planClashes(f3, ['knip.json'], new BoardIndex([f3, f1, f2], MACHINE), laneSets);

    // Assert
    should(result.waits).eql([]);
    should(result.unqueued.map(clash => clash.card.id)).eql(['F1']);
    should(result.unqueued[0]?.why).containEql('&F3 -> &F1 -> &F2 -> &F3');
  });

  it('should add a wait a finished holder’s recorded hold would only have turned into a note (round 11)', () => {
    // Arrange: F1 ships its PR with a helper H, which is DONE and recorded a hold on mitigation F2; F2 waits on F3; F3 claims after F1.
    const f1 = boardTask({ id: 'F1', ...linked(prOf(1)), ...NO_EDGE });
    const helper = (stage: 'triage' | 'done') =>
      workTask({ kind: 'make', stage, made: ['F2'] }, { id: 'H1', parent: { id: 'F1' } });
    const f2 = workTask(
      { kind: 'act', stage: 'spec', emergency: true, origin: { kind: 'mitigation', of: 'H1' } },
      { id: 'F2', parent: null, dependsOn: [{ task: { id: 'F3' }, until: 'shipped' }] },
    );
    const f3 = boardTask({ id: 'F3', laneId: 'todo' });
    const queue = (stage: 'triage' | 'done') =>
      planClashes(f3, ['knip.json'], new BoardIndex([f3, f1, helper(stage), f2], MACHINE), laneSets);

    // Act / Assert: a live holder closes the loop F3 -> F1 -> F2 -> F3 (a note); a done one holds nothing, so F3 queues behind F1
    should(queue('triage').waits).eql([]);
    should(queue('done').unqueued).eql([]);
    should(queue('done').waits.map(wait => wait.card.id)).eql(['F1']);
  });

  it('should report, not add, a wait whose PR already waits on this PR through a recorded hold', () => {
    // Arrange: F1 ships its own PR and holds on its mitigation F2, which rides F9's PR; F4 rides F9 too and claims after F1.
    const f9 = boardTask({ id: 'F9', ...linked(prOf(9)) });
    const f1 = workTask({ stage: 'triage', made: ['F2'] }, { id: 'F1', ...NO_EDGE, ...linked(prOf(1)) });
    const f2 = workTask(
      { kind: 'act', stage: 'spec', origin: { kind: 'mitigation', of: 'F1' } },
      { id: 'F2', parent: { id: 'F9' } },
    );
    const f4 = boardTask({ id: 'F4', parent: { id: 'F9' } });

    // Act
    const result = planClashes(f4, ['knip.json'], new BoardIndex([f9, f1, f2, f4], MACHINE), laneSets);

    // Assert
    should(result.waits).eql([]);
    should(result.unqueued.map(clash => clash.why)).eql(["&F1's PR already waits on this task's PR"]);
  });

  it('should still queue behind a task whose hold points at an unreadable task', () => {
    // Arrange: a hold on a task the board cannot read adds no edge between units.
    const f1 = workTask({ stage: 'triage', made: ['F9'] }, { id: 'F1', ...NO_EDGE });
    const f3 = boardTask({ id: 'F3' });

    // Act
    const result = planClashes(f3, ['knip.json'], new BoardIndex([f3, f1], MACHINE), laneSets);

    // Assert
    should(result.waits.map(wait => wait.card.id)).eql(['F1']);
  });
});
