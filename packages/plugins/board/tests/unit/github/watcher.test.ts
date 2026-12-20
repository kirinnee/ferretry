import { describe, it } from 'bun:test';
import { type Task, type PrLink, type ReleasedIn, UNFILED_PROJECT_ID, workSpecOf } from '../../../contract/index.ts';
import should from 'should';
import { actorOf, BoardError, BoardService, type PrBatch, requireValidTask } from '../../../daemon/lib/board/index.ts';
import { WorkService } from '../../../daemon/lib/work/stage-service.ts';
import {
  GH_MISSING_WARNING,
  type GhOutcome,
  GitHubWatcher,
  type GitHubWatcherPorts,
  ghSignedOutWarning,
  MAX_COMPARES_PER_TICK,
  MAX_PRS_PER_QUERY,
  POLL_IDLE_MS,
  POLL_OPEN_MS,
  UnfiledRefiler,
} from '../../../daemon/lib/github/index.ts';
import type { TranscriptTailResult } from '../../../daemon/lib/board/transcript-events.ts';
import type { TranscriptEvent } from '../../../daemon/lib/board/transcript-events.ts';
import {
  boardTask,
  FakeLanes,
  lanes,
  MemoryBoardStore,
  NOW,
  OTHER_PROJECT,
  oldQuickLanes,
  PROJECT,
  withHistory,
  world,
} from '../board/support.ts';
import { triage } from '../work/fixtures.ts';
import { answer, HEAD_SHA, prNode, prUrl, REPO, SHA } from './support.ts';

const RELEASE: ReleasedIn = { version: '4.110.0', tag: 'v4.110.0', at: '2026-10-30T09:30:00Z' };

const link = (number: number, overrides: Partial<PrLink> = {}): PrLink => ({
  url: prUrl(number),
  number,
  repo: REPO,
  state: 'unknown',
  draft: false,
  checks: 'none',
  mergedAt: null,
  mergeSha: null,
  releasedIn: null,
  polledAt: null,
  ...overrides,
});

const withLinks = (prs: readonly PrLink[], overrides: Partial<Task> = {}): Task =>
  boardTask({
    laneId: 'implement',
    workflow: 'quick',
    links: { prs: [...prs], branch: null, commits: [], docs: [] },
    ...overrides,
  });

const field = (args: readonly string[], name: string): string | undefined =>
  args.find(arg => arg.startsWith(`${name}=`))?.slice(name.length + 1);

/** Answers `gh` by what it was asked: a repository's GraphQL poll, or a compare. */
class FakeGh {
  readonly calls: string[][] = [];
  constructor(
    public graphql: (repo: string, args: readonly string[]) => GhOutcome = () => ({ kind: 'ok', stdout: answer({}) }),
    public compare: (tag: string) => GhOutcome = () => ({ kind: 'ok', stdout: 'behind\n' }),
  ) {}

  async run(args: readonly string[]): Promise<GhOutcome> {
    this.calls.push([...args]);
    if (args[1] === 'graphql') return this.graphql(`${field(args, 'owner')}/${field(args, 'name')}`, args);
    return this.compare(decodeURIComponent(args[1]?.split('...')[1] ?? ''));
  }

  polls(): number {
    return this.calls.filter(args => args[1] === 'graphql').length;
  }

  compares(): string[] {
    return this.calls
      .filter(args => args[1] !== 'graphql')
      .map(args => decodeURIComponent(args[1]?.split('...')[1] ?? ''));
  }
}

interface Rig {
  readonly watcher: GitHubWatcher;
  readonly store: MemoryBoardStore;
  readonly gh: FakeGh;
  readonly warnings: string[];
  readonly nudges: { ferret: string; reason: string; message: string }[];
  readonly clock: { ms: number };
  readonly stored: (id?: string) => Task;
  /** The board service's own ports (its keyed serial included), for a test that builds a second writer on the same board. */
  readonly ports: ReturnType<typeof world>;
  /** What the ferrets' transcripts and worker folder (`/w`) were asked: tail reads and `git` spawns. */
  readonly asked: { tails: number; git: number };
}

interface RigOptions {
  readonly cards: readonly Task[];
  /** The store the board is read from, built from the cards (a counting one, say). */
  readonly makeStore?: (cards: readonly Task[]) => MemoryBoardStore;
  /** The board's serial sections really exclude each other, as the daemon's do (the default runs every section at once). */
  readonly exclusive?: boolean;
  readonly gh?: FakeGh;
  readonly folders?: Readonly<Record<string, { readonly repo: string | null; readonly branch: string | null }>>;
  readonly cwds?: Readonly<Record<string, string>>;
  readonly projects?: readonly { readonly id: string; readonly name: string; readonly path: string }[];
  readonly listProjects?: () => Promise<
    readonly { readonly id: string; readonly name: string; readonly path: string }[]
  >;
  readonly transcripts?: Readonly<Record<string, TranscriptTailResult>>;
  /** Each ferret's transcript stamp, changed by the test; absent: the transcripts offer no stamp. */
  readonly stamps?: Record<string, string>;
  readonly version?: string;
  readonly failingNudges?: boolean;
  readonly board?: (service: BoardService) => GitHubWatcherPorts['board'];
  readonly lanes?: FakeLanes;
  /** The host's turn for the event loop, when it lends one. */
  readonly yieldToLoop?: () => Promise<void>;
  /** The board each session's folder names, for the Unfiled refile; absent is none. */
  readonly sessionBoards?: Readonly<Record<string, string>>;
  /** The archived boards (a name for an archived project's board, else `undefined`): the watcher leaves their tasks out of the watch. */
  readonly archived?: GitHubWatcherPorts['archived'];
}

const rig = (options: RigOptions): Rig => {
  const store = options.makeStore?.(options.cards) ?? new MemoryBoardStore(options.cards);
  const boardLanes =
    options.lanes ??
    new FakeLanes(
      new Map([
        [PROJECT, lanes(PROJECT)],
        [OTHER_PROJECT, lanes(OTHER_PROJECT, 'pr')],
        [UNFILED_PROJECT_ID, lanes(UNFILED_PROJECT_ID, 'quick')],
      ]),
    );
  const ports = world({ store, lanes: boardLanes });
  if (options.exclusive === true) {
    const tails = new Map<string, Promise<unknown>>();
    ports.serial.run = async (key, work) => {
      const run = (tails.get(key) ?? Promise.resolve()).catch(() => undefined).then(work);
      tails.set(key, run);
      return await run;
    };
  }
  const service = new BoardService(ports);
  const gh = options.gh ?? new FakeGh();
  const warnings: string[] = [];
  const nudges: { ferret: string; reason: string; message: string }[] = [];
  const clock = { ms: Date.parse(NOW) };
  const folders = options.folders ?? { '/p': { repo: REPO, branch: 'main' } };
  const board = options.board?.(service) ?? service;
  const asked = { tails: 0, git: 0 };
  const copies = {
    repositoryOf: async (path: string) => (path === '/w' && asked.git++, folders[path]?.repo ?? null),
    branchOf: async (path: string) => (path === '/w' && asked.git++, folders[path]?.branch ?? null),
  };
  const projects = {
    projects: options.listProjects ?? (async () => options.projects ?? [{ id: PROJECT, name: 'Ferretry', path: '/p' }]),
  };
  const diagnostics = { warn: (message: string) => warnings.push(message) };
  const now = () => new Date(clock.ms).toISOString();
  const watcher = new GitHubWatcher({
    board,
    gh,
    copies,
    sessions: {
      cwdOf: async ferret => {
        if (ferret === 'broken') throw new Error('no config');
        return options.cwds?.[ferret] ?? null;
      },
    },
    projects,
    transcripts: {
      ...(options.stamps === undefined ? {} : { stamp: async (ferret: string) => options.stamps?.[ferret] }),
      tail: async ferret => {
        asked.tails++;
        if (ferret === 'broken') throw new Error('unreadable');
        return options.transcripts?.[ferret] ?? { kind: 'unresolved' };
      },
    },
    nudges: {
      send: async (task, message, reason) => {
        if (options.failingNudges === true) throw new Error('session gone');
        nudges.push({ ferret: task.assignee ?? task.owner, reason, message });
      },
    },
    clock: {
      now,
      random: () => 0.5,
      ...(options.yieldToLoop === undefined ? {} : { yieldToLoop: options.yieldToLoop }),
    },
    diagnostics,
    unfiled: new UnfiledRefiler({
      board,
      sessions: { boardOf: async ferret => options.sessionBoards?.[ferret] ?? null },
      lanes: { laneSet: async projectId => await boardLanes.laneSet(projectId), propose: async () => null },
      projects,
      copies,
      clock: { now },
      diagnostics,
    }),
    version: options.version ?? '4.114.0',
    ...(options.archived === undefined ? {} : { archived: options.archived }),
  });
  return {
    watcher,
    store,
    gh,
    warnings,
    nudges,
    clock,
    asked,
    ports,
    stored: (id = 'F1') => store.cards.get(id) as Task,
  };
};

const repoAnswer =
  (fields: Parameters<typeof answer>[0]): ((repo: string) => GhOutcome) =>
  () => ({
    kind: 'ok',
    stdout: answer(fields),
  });

const events = (...pairs: readonly [string, string][]): TranscriptTailResult => ({
  kind: 'read',
  events: pairs.flatMap(([command, output], index) => [
    { kind: 'tool-call', call: { id: String(index), name: 'Bash', input: { command } } },
    { kind: 'tool-result', result: { callId: String(index), content: output, isError: false } },
  ]) as unknown as TranscriptEvent[],
});

describe('GitHubWatcher: polling', () => {
  it('should poll a repository once for its linked PRs, move the card, and wait a minute while one is open', async () => {
    const subject = rig({
      cards: [withLinks([link(940)]), withLinks([link(941)], { id: 'F2' })],
      gh: new FakeGh(repoAnswer({ prs: { 940: prNode(940), 941: prNode(941, { draft: true }) } })),
    });
    const report = await subject.watcher.tick();
    should(report).deepEqual({ polled: [REPO], written: ['F1', 'F2'], refiled: [], reachable: true });
    should(subject.gh.polls()).equal(1);
    should(subject.stored().laneId).equal('review');
    should(subject.stored().links.prs[0]).match({ state: 'open', checks: 'pending', polledAt: NOW });
    should(subject.stored('F2').links.prs[0]?.draft).be.true();
    // Not due again until the minute is up.
    should((await subject.watcher.tick()).polled).be.empty();
    subject.clock.ms += POLL_OPEN_MS;
    should((await subject.watcher.tick()).polled).deepEqual([REPO]);
    // Nothing new: no task is written again.
    should(subject.store.writes).have.length(2);
  });

  it('should back off to the idle pace when nothing in the repository is open', async () => {
    const merged = link(940, { state: 'merged', mergedAt: '2026-10-30T09:00:00Z', mergeSha: SHA, polledAt: NOW });
    const subject = rig({
      cards: [withLinks([merged], { laneId: 'merged' })],
      gh: new FakeGh(repoAnswer({ prs: { 940: prNode(940, { state: 'MERGED' }) }, releases: [] })),
    });
    await subject.watcher.tick();
    subject.clock.ms += POLL_OPEN_MS;
    should((await subject.watcher.tick()).polled).be.empty();
    subject.clock.ms += POLL_IDLE_MS;
    should((await subject.watcher.tick()).polled).deepEqual([REPO]);
  });

  it('should poll nothing for cards that cannot change: closed, dropped, or with nothing left to learn', async () => {
    const done = link(940, {
      state: 'merged',
      mergedAt: '2026-10-30T09:00:00Z',
      mergeSha: SHA,
      releasedIn: RELEASE,
      polledAt: NOW,
    });
    const subject = rig({
      cards: [
        withLinks([link(1)], { laneId: 'closed' }),
        withLinks([link(2)], { id: 'F2', dropped: { reason: 'gone', at: NOW } }),
        withLinks([done], { id: 'F3', laneId: 'tested' }),
        withLinks([link(4, { state: 'closed', polledAt: NOW })], { id: 'F4' }),
      ],
    });
    should(await subject.watcher.tick()).deepEqual({ polled: [], written: [], refiled: [], reachable: true });
    should(subject.gh.calls).be.empty();
  });

  it('should say once that gh is missing, keep PR state unknown, and look again at the idle pace', async () => {
    const gh = new FakeGh(() => ({ kind: 'missing' }));
    const subject = rig({ cards: [withLinks([link(940)])], gh });
    should((await subject.watcher.tick()).reachable).be.false();
    should(subject.stored().links.prs[0]?.state).equal('unknown');
    subject.clock.ms += POLL_OPEN_MS;
    should(subject.gh.polls()).equal(1);
    await subject.watcher.tick();
    should(subject.gh.polls()).equal(1);
    subject.clock.ms += POLL_IDLE_MS;
    await subject.watcher.tick();
    should(subject.gh.polls()).equal(2);
    should(subject.warnings).deepEqual([GH_MISSING_WARNING]);
    // Once it works again, a later loss is reported again.
    gh.graphql = repoAnswer({ prs: { 940: prNode(940) } });
    subject.clock.ms += POLL_IDLE_MS;
    should((await subject.watcher.tick()).reachable).be.true();
    gh.graphql = () => ({ kind: 'unauthenticated', detail: 'You are not logged into any GitHub hosts' });
    subject.clock.ms += POLL_IDLE_MS;
    await subject.watcher.tick();
    should(subject.warnings).deepEqual([
      GH_MISSING_WARNING,
      ghSignedOutWarning('You are not logged into any GitHub hosts'),
    ]);
  });

  it('should use what a failed call still answered, and warn once about a repository it could not read', async () => {
    const gh = new FakeGh(() => ({
      kind: 'failed',
      detail: 'Could not resolve to a PullRequest with the number of 941',
      stdout: answer({ prs: { 940: prNode(940) } }),
    }));
    const subject = rig({ cards: [withLinks([link(940), link(941)])], gh });
    await subject.watcher.tick();
    should(subject.stored().links.prs.map(pr => pr.state)).deepEqual(['open', 'unknown']);
    gh.graphql = () => ({ kind: 'failed', detail: 'HTTP 502', stdout: '' });
    for (const _ of [1, 2]) {
      subject.clock.ms += POLL_IDLE_MS;
      await subject.watcher.tick();
    }
    gh.graphql = () => ({ kind: 'ok', stdout: '{"data":{"repository":null}}' });
    subject.clock.ms += POLL_IDLE_MS;
    await subject.watcher.tick();
    should(subject.warnings).deepEqual([`GitHub watcher: could not poll ${REPO}: HTTP 502`]);
    gh.graphql = repoAnswer({ prs: { 940: prNode(940) } });
    subject.clock.ms += POLL_IDLE_MS;
    await subject.watcher.tick();
    gh.graphql = () => ({ kind: 'ok', stdout: '{"data":{"repository":null}}' });
    subject.clock.ms += POLL_OPEN_MS;
    await subject.watcher.tick();
    should(subject.warnings.at(-1)).equal(`GitHub watcher: could not poll ${REPO}: GitHub answered with no repository`);
  });

  it('should skip a repository name that is not owner/name, and poll at most eight repositories a tick', async () => {
    const repos = Array.from({ length: 10 }, (_, index) => `owner/repo-${String(index)}`);
    const subject = rig({
      cards: [
        withLinks([], { links: { prs: [], branch: 'feat/x', commits: [], docs: [] } }),
        ...repos.map((repo, index) =>
          withLinks([{ ...link(index + 1), url: prUrl(index + 1, repo), repo }], { id: `F${String(index + 2)}` }),
        ),
      ],
      folders: { '/p': { repo: 'not-a-repo', branch: null } },
    });
    should((await subject.watcher.tick()).polled).have.length(8);
    should((await subject.watcher.tick()).polled).have.length(2);
    should(subject.gh.calls.some(args => field(args, 'owner') === 'not-a-repo')).be.false();
  });
});

describe('GitHubWatcher: an archived board is not watched (round 11)', () => {
  it('should leave an archived project out of the poll, so its repository stops being asked about', async () => {
    // Arrange: one open PR on the archived project's board, another on a board that is not archived
    const subject = rig({
      cards: [withLinks([link(940)], { projectId: OTHER_PROJECT }), withLinks([link(941)], { id: 'F2' })],
      gh: new FakeGh(repoAnswer({ prs: { 941: prNode(941) } })),
      archived: async projectId => (projectId === OTHER_PROJECT ? 'Old project' : undefined),
    });

    // Act
    const report = await subject.watcher.tick();

    // Assert: the repository is asked about the live board's PR only, and the archived task is not written
    should(report.written).deepEqual(['F2']);
    const query = subject.gh.calls
      .filter(args => args[1] === 'graphql')
      .flat()
      .join(' ');
    should(query).containEql('941');
    should(query).not.containEql('940');
    should(subject.stored('F1').links.prs[0]?.state).equal('unknown');
  });

  it('should poll no repository at all when every watched board is archived, and keep watching a board it cannot ask about', async () => {
    // Arrange
    const archivedAll = rig({ cards: [withLinks([link(940)])], archived: async () => 'Old project' });
    const unaskable = rig({
      cards: [withLinks([link(940)])],
      gh: new FakeGh(repoAnswer({ prs: { 940: prNode(940) } })),
      archived: async () => {
        throw new Error('projects are unreadable');
      },
    });

    // Act / Assert
    should((await archivedAll.watcher.tick()).polled).deepEqual([]);
    should((await unaskable.watcher.tick()).polled).deepEqual([REPO]);
  });
});

describe('GitHubWatcher: auto-link', () => {
  it('should take up again, for the spec that stands, the open PR of the kept branch that only this card holds', async () => {
    const task = (holder: Partial<Task> = {}) =>
      withLinks([link(950, { specVersion: 1, state: 'open' })], {
        work: { kind: 'make', stage: 'work', spec: { version: 2, bytes: 0 } },
        links: { prs: [link(950, { specVersion: 1, state: 'open' })], branch: 'feat/x', commits: [], docs: [] },
        ...holder,
      });
    const gh = () =>
      new FakeGh(
        repoAnswer({ prs: { 950: prNode(950, { head: 'feat/x' }) }, branches: [[prNode(950, { head: 'feat/x' })]] }),
      );
    const mine = rig({ cards: [task()], gh: gh() });
    const shared = rig({ cards: [task(), task({ id: 'F2' })], gh: gh() });

    await mine.watcher.tick();
    await shared.watcher.tick();

    should(mine.stored().links.prs.map(pr => pr.specVersion)).deepEqual([1, 2]);
    // Another card holding the same PR keeps it: nothing moves to the revised spec of a card that does not own it.
    should(shared.stored().links.prs.map(pr => pr.specVersion)).deepEqual([1]);
  });

  it("should link an open PR from the card's branch, and a merge newer than the card, but not an old or closed one", async () => {
    const subject = rig({
      cards: [withLinks([], { links: { prs: [], branch: 'feat/x', commits: [], docs: [] } })],
      gh: new FakeGh(
        repoAnswer({
          branches: [
            [
              prNode(950, { head: 'feat/x' }),
              prNode(951, { head: 'feat/x', state: 'MERGED', mergedAt: '2026-10-30T11:00:00Z' }),
              prNode(952, { head: 'feat/x', state: 'MERGED', mergedAt: '2026-10-01T00:00:00Z' }),
              prNode(953, { head: 'feat/x', state: 'CLOSED' }),
            ],
          ],
        }),
      ),
    });
    await subject.watcher.tick();
    const task = subject.stored();
    should(task.links.prs.map(pr => pr.number)).deepEqual([950, 951]);
    should(
      task.history.filter(event => event.type === 'note').map(event => (event as { text: string }).text),
    ).deepEqual([
      "PR #950 linked automatically: its head branch feat/x is the task's branch",
      "PR #951 linked automatically: its head branch feat/x is the task's branch",
    ]);
    // #950 is still open beside the merged #951, and an open PR never pulls a card back (&F6753).
    should(task.laneId).equal('merged');
    should(field(subject.gh.calls[0] ?? [], 'b0')).equal('feat/x');
  });

  it("should link from the assignee's checked-out branch only when it is that session's one card", async () => {
    const answerWith = repoAnswer({ branches: [[prNode(960, { head: 'feat/w' })]] });
    const alone = rig({
      cards: [withLinks([], { assignee: 'worker' })],
      cwds: { worker: '/w' },
      folders: { '/p': { repo: REPO, branch: 'main' }, '/w': { repo: REPO, branch: 'feat/w' } },
      gh: new FakeGh(answerWith),
    });
    await alone.watcher.tick();
    should(alone.stored().links.prs.map(pr => pr.number)).deepEqual([960]);
    should(alone.stored().history.at(2)).match({
      type: 'note',
      text: 'PR #960 linked automatically: its head branch feat/w is checked out where worker works',
    });

    const shared = rig({
      cards: [withLinks([], { assignee: 'worker' }), withLinks([], { id: 'F2', assignee: 'worker' })],
      cwds: { worker: '/w' },
      folders: { '/p': { repo: REPO, branch: 'main' }, '/w': { repo: REPO, branch: 'feat/w' } },
      gh: new FakeGh(answerWith),
    });
    await shared.watcher.tick();
    should(shared.gh.calls).be.empty();
  });

  it("should not link the holder's branch to a card made from an issue, and keep the holder's own card linkable", async () => {
    const answerWith = repoAnswer({ branches: [[prNode(960, { head: 'feat/w' })]] });
    const issue = withLinks([], {
      id: 'F9',
      assignee: 'worker',
      ask: { text: 'Look at GitHub issue o/r#40', source: 'https://github.com/o/r/issues/40' },
    });
    const subject = rig({
      cards: [withLinks([], { assignee: 'worker' }), issue],
      cwds: { worker: '/w' },
      folders: { '/p': { repo: REPO, branch: 'main' }, '/w': { repo: REPO, branch: 'feat/w' } },
      gh: new FakeGh(answerWith),
    });
    await subject.watcher.tick();
    // The holder has two cards, yet only the real one counts: its PR is linked, the issue card gets nothing.
    should(subject.stored().links.prs.map(pr => pr.number)).deepEqual([960]);
    should(subject.stored('F9').links.prs).be.empty();
  });

  it('should look at no work for a card made from an issue even when it is its holder’s only card', async () => {
    const subject = rig({
      cards: [
        withLinks([], {
          assignee: 'worker',
          ask: { text: 'Look at GitHub issue o/r#40', source: 'https://github.com/o/r/issues/40' },
        }),
      ],
      cwds: { worker: '/w' },
      folders: { '/p': { repo: REPO, branch: 'main' }, '/w': { repo: REPO, branch: 'feat/w' } },
    });
    await subject.watcher.tick();
    should(subject.gh.calls).be.empty();
    should(subject.asked).deepEqual({ tails: 0, git: 0 });
  });

  it('should look for no branch where the session sits on a shared branch, has no folder, or cannot be read', async () => {
    const subject = rig({
      cards: [
        withLinks([], { assignee: 'on-main' }),
        withLinks([], { id: 'F2', assignee: 'nowhere' }),
        withLinks([], { id: 'F3', assignee: 'broken' }),
        withLinks([], { id: 'F4', links: { prs: [], branch: 'main', commits: [], docs: [] } }),
      ],
      cwds: { 'on-main': '/m' },
      folders: { '/p': { repo: REPO, branch: 'main' }, '/m': { repo: REPO, branch: 'main' } },
    });
    await subject.watcher.tick();
    should(subject.gh.calls).be.empty();
  });

  it("should link the PRs a session's own gh pr create printed, unless another card has them", async () => {
    const created = events(['gh pr create --fill', prUrl(970)], ['gh pr create --fill', prUrl(971)]);
    const subject = rig({
      cards: [withLinks([], { assignee: 'worker' }), withLinks([link(971)], { id: 'F2', laneId: 'closed' })],
      transcripts: { worker: created },
    });
    await subject.watcher.tick();
    should(subject.stored().links.prs.map(pr => pr.url)).deepEqual([prUrl(970)]);
    should(subject.stored().links.prs[0]?.state).equal('unknown');
    should(subject.stored().history.at(2)).match({
      text: 'PR #970 linked automatically: worker opened it with gh pr create',
    });
  });

  it('should read nothing from a transcript it cannot read', async () => {
    const subject = rig({
      cards: [withLinks([], { assignee: 'broken' }), withLinks([], { id: 'F2', assignee: 'gone' })],
      transcripts: { gone: { kind: 'unreadable' } },
    });
    should((await subject.watcher.tick()).written).be.empty();
  });
});

describe('GitHubWatcher: a transcript is read only when it moved', () => {
  const rigWith = (
    stamps: Record<string, string>,
    cards: readonly Task[] = [withLinks([], { assignee: 'worker' })],
    said = events(['gh pr create --fill', prUrl(970)]),
  ) =>
    rig({
      cards,
      cwds: { worker: '/w' },
      folders: { '/p': { repo: REPO, branch: 'main' }, '/w': { repo: REPO, branch: 'feat/w' } },
      transcripts: { worker: said },
      stamps,
    });

  it('should read the tail and spawn git once while the stamp stands, and again when it moves', async () => {
    const stamps = { worker: 'a:1:1' };
    const subject = rigWith(
      stamps,
      [withLinks([], { assignee: 'worker' }), withLinks([], { id: 'F2', assignee: 'idle' })],
      events(['ls', 'a b']),
    );
    await subject.watcher.tick();
    should(subject.asked).deepEqual({ tails: 2, git: 2 });
    for (let tick = 0; tick < 3; tick++) await subject.watcher.tick();
    should(subject.asked).deepEqual({ tails: 2, git: 2 });
    stamps.worker = 'a:2:2';
    await subject.watcher.tick();
    should(subject.asked).deepEqual({ tails: 3, git: 4 });
  });

  it('should still link from what it remembered while the transcript stands still', async () => {
    const subject = rigWith({ worker: 'a:1:1' });
    await subject.watcher.tick();
    subject.store.cards.delete('F1');
    // A later revision of the task (a note): the same poll is a new edge once the card has moved on.
    const base = boardTask();
    subject.store.cards.set(
      'F1',
      withLinks([], {
        assignee: 'worker',
        history: [...base.history, { seq: 2, at: NOW, actor: base.createdBy, type: 'note', text: 'again' }],
      }),
    );
    await subject.watcher.tick();
    should(subject.stored().links.prs.map(pr => pr.number)).deepEqual([970]);
    should(subject.asked.tails).equal(1);
  });

  it('should not look at a ferret for a task that already has its PR', async () => {
    const subject = rigWith({ worker: 'a:1:1' }, [withLinks([link(970)], { assignee: 'worker' })]);
    await subject.watcher.tick();
    should(subject.asked).deepEqual({ tails: 0, git: 0 });
  });

  it('should read nothing on a tick after the first when 1,000 open tasks stand still', async () => {
    const ids = Array.from({ length: 1000 }, (_, index) => `w${String(index)}`);
    const subject = rig({
      cards: ids.map((id, index) => withLinks([], { id: `T${String(index)}`, assignee: id })),
      cwds: Object.fromEntries(ids.map(id => [id, '/w'])),
      folders: { '/p': { repo: REPO, branch: 'main' }, '/w': { repo: REPO, branch: 'feat/w' } },
      stamps: Object.fromEntries(ids.map(id => [id, '1'])),
    });
    await subject.watcher.tick();
    should(subject.asked).deepEqual({ tails: 1000, git: 2000 });
    await subject.watcher.tick();
    should(subject.asked).deepEqual({ tails: 1000, git: 2000 });
  });

  it('should read every tick when the transcript offers no stamp', async () => {
    const subject = rig({
      cards: [withLinks([], { assignee: 'worker' })],
      cwds: { worker: '/w' },
      folders: { '/p': { repo: REPO, branch: 'main' }, '/w': { repo: REPO, branch: 'feat/w' } },
    });
    await subject.watcher.tick();
    await subject.watcher.tick();
    should(subject.asked).deepEqual({ tails: 2, git: 4 });
  });
});

describe('GitHubWatcher: releases', () => {
  const merged = (overrides: Partial<PrLink> = {}) =>
    link(940, {
      state: 'merged',
      checks: 'passing',
      mergedAt: '2026-10-30T09:00:00Z',
      mergeSha: SHA,
      polledAt: NOW,
      ...overrides,
    });
  const releases = [
    { tagName: 'v4.112.0', publishedAt: '2026-10-30T12:00:00Z' },
    { tagName: 'v4.111.0', publishedAt: '2026-10-30T11:00:00Z' },
    { tagName: 'v4.110.0', publishedAt: '2026-10-30T10:00:00Z' },
    { tagName: 'v4.109.0', publishedAt: '2026-10-30T08:00:00Z' },
  ];
  const polled = repoAnswer({ prs: { 940: prNode(940, { state: 'MERGED', rollup: 'SUCCESS' }) }, releases });

  it('should cache the first release containing the merge, and move the card on as far as this machine runs', async () => {
    const gh = new FakeGh(polled, tag => ({ kind: 'ok', stdout: tag === 'v4.110.0' ? 'behind\n' : 'ahead\n' }));
    const subject = rig({ cards: [withLinks([merged()], { laneId: 'merged' })], gh, version: '4.111.0' });
    await subject.watcher.tick();
    should(gh.compares()).deepEqual(['v4.110.0', 'v4.111.0']);
    should(subject.stored().links.prs[0]?.releasedIn).deepEqual({
      version: '4.111.0',
      tag: 'v4.111.0',
      at: '2026-10-30T11:00:00Z',
    });
    should(subject.stored().laneId).equal('tested');
  });

  it('should wait in Released when this machine runs an older version, or a development build', async () => {
    for (const version of ['4.100.0', 'dev']) {
      const subject = rig({
        cards: [withLinks([merged()], { laneId: 'merged' })],
        gh: new FakeGh(polled, () => ({ kind: 'ok', stdout: 'ahead' })),
        version,
      });
      await subject.watcher.tick();
      should(subject.stored().laneId).equal('released');
    }
  });

  it('should compare each tag with a merge once, at most three per PR, and stop at an answer it cannot read', async () => {
    const gh = new FakeGh(polled);
    const subject = rig({ cards: [withLinks([merged()], { laneId: 'merged' })], gh });
    await subject.watcher.tick();
    should(gh.compares()).deepEqual(['v4.110.0', 'v4.111.0', 'v4.112.0']);
    should(subject.stored().links.prs[0]?.releasedIn).be.null();
    subject.clock.ms += POLL_IDLE_MS;
    await subject.watcher.tick();
    should(gh.compares()).have.length(3);

    const unreadable = new FakeGh(polled, () => ({ kind: 'failed', detail: 'HTTP 404', stdout: '' }));
    const other = rig({ cards: [withLinks([merged()], { laneId: 'merged' })], gh: unreadable });
    await other.watcher.tick();
    should(unreadable.compares()).deepEqual(['v4.110.0']);
  });

  it('should find the release of a PR that merged on this very poll', async () => {
    const gh = new FakeGh(polled, () => ({ kind: 'ok', stdout: 'identical' }));
    const subject = rig({ cards: [withLinks([link(940)], { laneId: 'review' })], gh });
    await subject.watcher.tick();
    should(subject.stored().links.prs[0]?.releasedIn?.version).equal('4.110.0');
    should(subject.stored().laneId).equal('tested');
  });

  it(`should spend at most ${String(MAX_COMPARES_PER_TICK)} compares a tick across every card`, async () => {
    // Each its own merge commit: a tag known not to contain one merge says nothing of another.
    const sha = (index: number) => String(index).repeat(40);
    const tasks = Array.from({ length: 5 }, (_, index) =>
      withLinks([{ ...merged({ mergeSha: sha(index) }), url: prUrl(940 + index), number: 940 + index }], {
        id: `F${String(index + 1)}`,
        laneId: 'merged',
      }),
    );
    const prs = Object.fromEntries(
      tasks.map((_, index) => [
        940 + index,
        prNode(940 + index, { state: 'MERGED', rollup: 'SUCCESS', sha: sha(index) }),
      ]),
    );
    const gh = new FakeGh(repoAnswer({ prs, releases }));
    const subject = rig({ cards: tasks, gh });
    await subject.watcher.tick();
    should(gh.compares()).have.length(MAX_COMPARES_PER_TICK);
  });

  it('should catch a stale card up on the next poll, with no event for it to wait on', async () => {
    const settled = link(940, { state: 'merged', mergedAt: '2026-10-30T09:00:00Z', mergeSha: SHA, polledAt: NOW });
    const subject = rig({
      cards: [withLinks([settled], { laneId: 'implement' })],
      gh: new FakeGh(repoAnswer({ prs: { 940: prNode(940, { state: 'MERGED' }) }, releases: [] })),
    });
    should((await subject.watcher.tick()).written).deepEqual(['F1']);
    should(subject.stored().laneId).equal('merged');
    const [event] = subject.stored().history.filter(entry => entry.type === 'moved');
    should(event).match({ auto: true, trigger: 'pr.merged', reason: 'PR #940 merged', actor: { kind: 'daemon' } });
  });

  it('should reconcile a card whose PRs need no polling at all, on every tick', async () => {
    const shipped = link(940, {
      state: 'merged',
      mergedAt: '2026-10-30T09:00:00Z',
      mergeSha: SHA,
      releasedIn: RELEASE,
      polledAt: NOW,
    });
    const subject = rig({
      cards: [
        withLinks([shipped], { laneId: 'implement' }),
        withLinks([{ ...shipped, url: prUrl(941), number: 941 }], { id: 'F2', laneId: 'plan' }),
      ],
      version: '4.109.0',
    });
    await subject.watcher.tick();
    should(subject.stored().laneId).equal('released');
    // A task waiting at the Plan gate stays there: only the owner passes a gate (docs/board.md § Tasks show progress).
    should(subject.stored('F2').laneId).equal('plan');
    should(subject.gh.calls).be.empty();
    // The release reaches this machine: the next tick finds it, with nothing new from GitHub.
    const running = rig({ cards: [subject.stored(), subject.stored('F2')], version: '4.110.0' });
    await running.watcher.tick();
    should(running.stored().laneId).equal('tested');
    should(running.stored('F2').laneId).equal('plan');
  });

  it('should leave a card the owner sent back after its PR merged where it was sent', async () => {
    const settled = link(940, { state: 'merged', mergedAt: '2026-10-30T09:00:00Z', mergeSha: SHA, polledAt: NOW });
    const base = withLinks([settled], { laneId: 'implement' });
    const sentBack = withHistory(base, [
      ...base.history,
      {
        seq: 2,
        at: '2026-10-30T09:30:00Z',
        actor: { kind: 'owner' as const },
        type: 'moved' as const,
        from: 'tested',
        to: 'implement',
        backward: true,
        reason: 'not good',
      },
    ]);
    const subject = rig({
      cards: [sentBack],
      gh: new FakeGh(repoAnswer({ prs: { 940: prNode(940, { state: 'MERGED' }) }, releases: [] })),
    });
    await subject.watcher.tick();
    should(subject.stored().laneId).equal('implement');
  });

  it('should look at a PR it has never asked about at once, not when its repository is next due', async () => {
    const subject = rig({
      cards: [
        withLinks([link(940, { state: 'merged', mergedAt: '2026-10-30T09:00:00Z', mergeSha: SHA, polledAt: NOW })]),
      ],
      gh: new FakeGh(
        repoAnswer({
          prs: { 940: prNode(940, { state: 'MERGED' }), 941: prNode(941, { state: 'MERGED' }) },
          releases: [],
        }),
      ),
    });
    await subject.watcher.tick();
    should(subject.gh.polls()).equal(1);
    // The repository is now idle for ten minutes. A task imported or linked with an unknown PR is looked at anyway.
    subject.store.cards.set('F2', withLinks([link(941)], { id: 'F2' }));
    should((await subject.watcher.tick()).polled).deepEqual([REPO]);
    should(subject.stored('F2').laneId).equal('merged');
    // And only once: a PR GitHub left unknown waits for the cadence like any other.
    subject.store.cards.set('F3', withLinks([link(942)], { id: 'F3' }));
    await subject.watcher.tick();
    should(subject.gh.polls()).equal(3);
    should((await subject.watcher.tick()).polled).be.empty();
  });

  it('should keep a card at the To test gate when an open PR sits beside the shipped one, and only cache the PR', async () => {
    const shipped = link(1008, {
      state: 'merged',
      mergedAt: '2026-10-30T09:00:00Z',
      mergeSha: SHA,
      releasedIn: RELEASE,
      polledAt: NOW,
    });
    const subject = rig({
      cards: [withLinks([shipped, link(1013)], { laneId: 'tested' })],
      gh: new FakeGh(
        repoAnswer({
          prs: {
            1008: prNode(1008, { state: 'MERGED' }),
            1013: prNode(1013, { rollup: 'FAILURE', createdAt: '2026-10-30T10:00:00Z' }),
          },
          releases: [],
        }),
      ),
      version: '4.110.0',
    });
    should((await subject.watcher.tick()).written).deepEqual(['F1']);
    should(subject.stored().laneId).equal('tested');
    should(subject.stored().links.prs[1]).match({ state: 'open', createdAt: '2026-10-30T10:00:00Z' });
    const moved = subject.stored().history.filter(entry => entry.type === 'moved');
    // Settled: a later tick does not move it either.
    subject.clock.ms += POLL_OPEN_MS * 2;
    await subject.watcher.tick();
    should(subject.stored().laneId).equal('tested');
    should(subject.stored().history.filter(entry => entry.type === 'moved')).have.length(moved.length);
  });

  it('should keep a card at the To test gate for a parallel PR opened before the merge, and for one with no open time', async () => {
    const shipped = link(1008, {
      state: 'merged',
      mergedAt: '2026-10-30T09:00:00Z',
      mergeSha: SHA,
      releasedIn: RELEASE,
      polledAt: NOW,
    });
    const stale = rig({
      cards: [withLinks([shipped, link(1005)], { laneId: 'tested' })],
      gh: new FakeGh(
        repoAnswer({ prs: { 1008: prNode(1008, { state: 'MERGED' }), 1005: prNode(1005) }, releases: [] }),
      ),
      version: '4.110.0',
    });
    await stale.watcher.tick();
    should(stale.stored().laneId).equal('tested');
    const unsaid = rig({
      cards: [withLinks([shipped, link(1013)], { laneId: 'tested' })],
      gh: new FakeGh(
        repoAnswer({
          prs: { 1008: prNode(1008, { state: 'MERGED' }), 1013: prNode(1013, { createdAt: null }) },
          releases: [],
        }),
      ),
      version: '4.110.0',
    });
    await unsaid.watcher.tick();
    should(unsaid.stored().laneId).equal('tested');
  });

  it('should move a released card to To test without asking GitHub anything', async () => {
    const subject = rig({ cards: [withLinks([merged({ releasedIn: RELEASE })], { laneId: 'released' })] });
    should((await subject.watcher.tick()).written).deepEqual(['F1']);
    should(subject.stored().laneId).equal('tested');
    should(subject.gh.calls).be.empty();
  });
});

describe('GitHubWatcher: nudges and refiling', () => {
  it('should nudge the card ferret when a PR closes unmerged, and report a nudge it could not send', async () => {
    const closed = repoAnswer({ prs: { 940: prNode(940, { state: 'CLOSED' }) } });
    const subject = rig({
      cards: [withLinks([link(940, { state: 'open', polledAt: NOW })], { laneId: 'review' })],
      gh: new FakeGh(closed),
    });
    await subject.watcher.tick();
    should(subject.nudges.map(nudge => nudge.ferret)).deepEqual(['lead']);
    should(subject.nudges.map(nudge => nudge.reason)).deepEqual(['closed-unmerged']);
    const failing = rig({
      cards: [withLinks([link(940, { state: 'open', polledAt: NOW })], { laneId: 'review' })],
      gh: new FakeGh(closed),
      failingNudges: true,
    });
    await failing.watcher.tick();
    should(failing.warnings).deepEqual(['GitHub watcher: could not nudge anyone about &F1: session gone']);
  });

  it('should refile an Unfiled card to the project that owns its PR at once, and only the first such project', async () => {
    const done = link(940, { state: 'closed', polledAt: NOW });
    const subject = rig({
      cards: [withLinks([done], { projectId: UNFILED_PROJECT_ID, laneId: 'doing' })],
      projects: [
        { id: OTHER_PROJECT, name: 'Nothing', path: '/none' },
        { id: PROJECT, name: 'Ferretry', path: '/p' },
        { id: OTHER_PROJECT, name: 'Clone', path: '/clone' },
      ],
      folders: { '/p': { repo: REPO, branch: 'main' }, '/clone': { repo: REPO, branch: 'main' } },
    });
    should((await subject.watcher.tick()).refiled).deepEqual(['F1']);
    should(subject.stored()).match({ projectId: PROJECT, laneId: 'implement' });
    should(subject.stored().history.at(-1)).match({ type: 'refiled', actor: { kind: 'daemon' }, toProject: PROJECT });
  });

  it('should move a merged card on the Unfiled board to To test when no project claims it', async () => {
    // Arrange: a PR in a repository no project owns, and a ferret whose folder names no board.
    const elsewhere = link(96, {
      url: prUrl(96, 'AtomiCloud/nix-registry'),
      repo: 'AtomiCloud/nix-registry',
      state: 'merged',
      mergedAt: '2026-10-30T09:00:00Z',
      mergeSha: SHA,
      polledAt: NOW,
    });
    const subject = rig({
      cards: [withLinks([elsewhere], { projectId: UNFILED_PROJECT_ID, laneId: 'doing' })],
      gh: new FakeGh(repoAnswer({ prs: { 96: prNode(96, { repo: 'AtomiCloud/nix-registry', state: 'MERGED' }) } })),
    });

    // Act
    const report = await subject.watcher.tick();

    // Assert
    should(report.refiled).deepEqual([]);
    should(subject.stored()).match({ projectId: UNFILED_PROJECT_ID, laneId: 'to-test' });
    should(subject.stored().history.at(-1)).match({ type: 'moved', to: 'to-test', trigger: 'pr.merged' });
  });

  it('should refile an Unfiled card with no PR to the board its ferret’s folder names', async () => {
    // Arrange
    const subject = rig({
      cards: [boardTask({ projectId: UNFILED_PROJECT_ID, laneId: 'doing', workflow: 'quick' })],
      sessionBoards: { lead: OTHER_PROJECT },
    });

    // Act / Assert
    should((await subject.watcher.tick()).refiled).deepEqual(['F1']);
    should(subject.stored()).match({ projectId: OTHER_PROJECT, laneId: 'implement' });
  });

  it('should move a card whose PRs were all final before its lane set changed, on the next tick, asking GitHub nothing (&F116)', async () => {
    // Arrange: every PR merged and released, cached long ago, while Unfiled still had the quick lanes from before To test.
    const final = (number: number, version: string) =>
      link(number, {
        state: 'merged',
        checks: 'passing',
        mergedAt: '2026-10-30T14:10:43Z',
        mergeSha: SHA,
        releasedIn: { version, tag: `v${version}`, at: '2026-10-30T14:45:03Z' },
        polledAt: '2026-10-30T14:45:45.681Z',
      });
    const sets = new Map([[UNFILED_PROJECT_ID, oldQuickLanes(UNFILED_PROJECT_ID)]]);
    const subject = rig({
      cards: [
        withLinks([final(990, '4.128.0'), final(1048, '4.140.0'), final(1063, '4.142.0')], {
          id: 'F116',
          projectId: UNFILED_PROJECT_ID,
          laneId: 'doing',
        }),
      ],
      lanes: new FakeLanes(sets),
      projects: [],
    });
    await subject.watcher.tick();
    should(subject.stored('F116').laneId).equal('doing');

    // Act: the boot migration gives the set its To test lane.
    sets.set(UNFILED_PROJECT_ID, lanes(UNFILED_PROJECT_ID, 'quick'));
    await subject.watcher.tick();

    // Assert
    should(subject.stored('F116').laneId).equal('to-test');
    should(subject.stored('F116').history.at(-1)).match({
      type: 'moved',
      from: 'doing',
      to: 'to-test',
      trigger: 'release.published',
      reason: 'PR #990, #1048, #1063 released in 4.128.0, 4.140.0, 4.142.0',
    });
    should(subject.gh.polls()).equal(0);
  });

  it('should warn once about a project it cannot give lanes to, and about projects it cannot list', async () => {
    const subject = rig({
      cards: [
        withLinks([link(940, { state: 'closed', polledAt: NOW })], {
          projectId: UNFILED_PROJECT_ID,
          laneId: 'doing',
        }),
      ],
      lanes: new FakeLanes(new Map([[UNFILED_PROJECT_ID, lanes(UNFILED_PROJECT_ID, 'quick')]])),
    });
    await subject.watcher.tick();
    await subject.watcher.tick();
    should(subject.warnings).have.length(1);
    should(subject.warnings[0]).match(/^Unfiled board: could not propose lanes for project /u);

    const unlisted = rig({ cards: [], listProjects: async () => Promise.reject(new Error('registry damaged')) });
    await unlisted.watcher.tick();
    unlisted.clock.ms += POLL_IDLE_MS;
    await unlisted.watcher.tick();
    should(unlisted.warnings).deepEqual(['GitHub watcher: could not list the projects: registry damaged']);
  });

  it('should warn once about a card it could not write, and leave a card on a board without lanes alone', async () => {
    const subject = rig({
      cards: [
        withLinks([link(940)]),
        withLinks([link(941)], { id: 'F2', projectId: '33333333-3333-4333-8333-333333333333' }),
      ],
      gh: new FakeGh(repoAnswer({ prs: { 940: prNode(940), 941: prNode(941) } })),
      board: service => ({
        snapshot: async () => await service.snapshot(),
        act: async (...parameters) => await service.act(...parameters),
        recordPullRequests: async () => Promise.reject(new Error('disk full')),
      }),
    });
    await subject.watcher.tick();
    subject.clock.ms += POLL_OPEN_MS;
    await subject.watcher.tick();
    should(subject.warnings).deepEqual(['GitHub watcher: could not update &F1: disk full']);
  });
});

describe('GitHubWatcher: the job', () => {
  it('should write nothing more once stopped in the middle of a tick', async () => {
    const controller = new AbortController();
    const stop = (): void => controller.abort();
    const gh = new FakeGh((_, __) => {
      stop();
      return { kind: 'ok', stdout: answer({ prs: { 940: prNode(940) } }) };
    });
    const subject = rig({
      cards: [
        withLinks([link(940)]),
        withLinks([link(1, { repo: 'other/repo', url: prUrl(1, 'other/repo') })], { id: 'F2' }),
      ],
      gh,
    });
    should(await subject.watcher.run(controller.signal)).match({ polled: [REPO], written: [], refiled: [] });
    should(subject.gh.polls()).equal(1);
  });

  it('should report a tick that failed and carry on', async () => {
    const subject = rig({
      cards: [],
      board: service => ({
        snapshot: async () => Promise.reject(new Error('store locked')),
        act: async (...parameters) => await service.act(...parameters),
        recordPullRequests: async (...parameters) => await service.recordPullRequests(...parameters),
      }),
    });
    should(await subject.watcher.run()).be.null();
    should(subject.warnings).deepEqual(['GitHub watcher: a tick failed: store locked']);
    const healthy = rig({ cards: [] });
    should(await healthy.watcher.run()).deepEqual({ polled: [], written: [], refiled: [], reachable: true });
  });

  it('should build the board index once a tick however many cards it watches', async () => {
    const tasks = [940, 941, 942, 943].map(number => withLinks([link(number)], { id: `F${number}` }));
    const prs = Object.fromEntries(tasks.map(watched => [watched.links.prs[0]?.number ?? 0, prNode(0)]));
    // A BoardIndex walks the tasks it is built from twice (by id, then by edges), so each walk of the snapshot's
    // array is one half of one construction.
    let walks = 0;
    const snapshotTasks = [...tasks];
    snapshotTasks[Symbol.iterator] = function* (): Generator<Task> {
      walks += 1;
      for (let at = 0; at < this.length; at += 1) yield this[at] as Task;
    };
    const subject = rig({
      cards: tasks,
      gh: new FakeGh(
        repoAnswer({ prs: Object.fromEntries(Object.keys(prs).map(number => [number, prNode(Number(number))])) }),
      ),
      board: service => ({
        snapshot: async () => ({ ...(await service.snapshot()), cards: snapshotTasks }),
        act: async (...parameters) => await service.act(...parameters),
        recordPullRequests: async (...parameters) => await service.recordPullRequests(...parameters),
      }),
    });
    const report = await subject.watcher.tick();
    should(report.written).have.length(tasks.length);
    should(walks).equal(2);
  });
});

describe('GitHubWatcher: forward only, on an edge (&F6753)', () => {
  const movesOf = (card: Task) => card.history.filter(entry => entry.type === 'moved');
  const ticks = async (subject: Rig, count: number): Promise<void> => {
    for (let index = 0; index < count; index++) {
      subject.clock.ms += POLL_OPEN_MS * 2;
      await subject.watcher.tick();
    }
  };
  const done = (number: number): PrLink =>
    link(number, { state: 'merged', mergedAt: '2026-10-30T09:00:00Z', mergeSha: SHA, polledAt: NOW });

  it('should keep a Merged card where it is while two merged PRs are polled again and again', async () => {
    const subject = rig({
      cards: [withLinks([done(2546), done(2547)], { laneId: 'merged' })],
      gh: new FakeGh(
        repoAnswer({
          prs: { 2546: prNode(2546, { state: 'MERGED' }), 2547: prNode(2547, { state: 'MERGED' }) },
          releases: [],
        }),
      ),
    });
    const before = movesOf(subject.stored()).length;
    await ticks(subject, 5);
    should(subject.stored().laneId).equal('merged');
    should(movesOf(subject.stored())).have.length(before);
  });

  it('should keep a Merged card where it is when a second PR beside the merged one is open', async () => {
    const subject = rig({
      cards: [withLinks([done(2546), link(2550, { state: 'open', polledAt: NOW })], { laneId: 'merged' })],
      gh: new FakeGh(
        repoAnswer({
          prs: { 2546: prNode(2546, { state: 'MERGED' }), 2550: prNode(2550, { createdAt: '2026-10-30T10:00:00Z' }) },
          releases: [],
        }),
      ),
    });
    await ticks(subject, 3);
    should(subject.stored().laneId).equal('merged');
    should(movesOf(subject.stored())).have.length(0);
  });

  it('should move an active card forward once when its PR goes from open to merged', async () => {
    const subject = rig({
      cards: [withLinks([link(2546, { state: 'open', polledAt: NOW })], { laneId: 'implement' })],
      gh: new FakeGh(repoAnswer({ prs: { 2546: prNode(2546, { state: 'MERGED' }) }, releases: [] })),
    });
    await ticks(subject, 1);
    should(subject.stored().laneId).equal('merged');
    should(movesOf(subject.stored())).have.length(1);
    await ticks(subject, 3);
    should(movesOf(subject.stored())).have.length(1);
  });

  it('should leave a card a person moved after the PR event where the person put it', async () => {
    const base = withLinks(
      [link(2546, { state: 'open', draft: false, polledAt: NOW, createdAt: '2026-10-30T08:00:00Z' })],
      {
        laneId: 'implement',
      },
    );
    const sentBack = withHistory(base, [
      ...base.history,
      {
        seq: 2,
        at: '2026-10-30T09:30:00Z',
        actor: { kind: 'owner' as const },
        type: 'moved' as const,
        from: 'review',
        to: 'implement',
        backward: true,
        reason: 'not ready',
      },
    ]);
    const subject = rig({
      cards: [sentBack],
      gh: new FakeGh(repoAnswer({ prs: { 2546: prNode(2546) }, releases: [] })),
    });
    await ticks(subject, 3);
    should(subject.stored().laneId).equal('implement');
  });
});

describe('GitHubWatcher: a Work task whose build waits on a green merge', () => {
  const SPEC = workSpecOf({ version: 1, markdown: '## Goal\n\nShip it.\n\n## Built check\n\nmerged green\n' });
  const mergedLink = (overrides: Partial<PrLink> = {}): PrLink =>
    link(940, {
      state: 'merged',
      checks: 'passing',
      mergedAt: '2026-10-30T09:00:00Z',
      mergeSha: SHA,
      polledAt: NOW,
      createdAt: '2026-10-30T08:00:00Z',
      ...overrides,
    });
  const work = (prs: readonly PrLink[], overrides: Partial<Task> = {}): Task =>
    withLinks(prs, {
      laneId: 'doing',
      work: { kind: 'make', stage: 'work', triage: triage(), spec: SPEC },
      ...overrides,
    });
  const mergedGreen = repoAnswer({ prs: { 940: prNode(940, { state: 'MERGED', rollup: 'SUCCESS' }) }, releases: [] });

  it('should build the task from a cache that already shows the merge green, though the poll changed nothing', async () => {
    // Arrange
    const subject = rig({ cards: [work([mergedLink()])], gh: new FakeGh(mergedGreen) });

    // Act
    const report = await subject.watcher.tick();

    // Assert
    should(report.written).deepEqual(['F1']);
    should(subject.stored().work?.stage).equal('built');
  });

  it('should keep asking about a merged PR of a task at work even after its release was seen, until the checks decide', async () => {
    // Arrange: merged with a release, checks still pending in the cache; GitHub now says they passed
    const pending = mergedLink({ checks: 'pending', releasedIn: RELEASE });
    const subject = rig({ cards: [work([pending])], gh: new FakeGh(mergedGreen) });

    // Act
    const report = await subject.watcher.tick();

    // Assert
    should(subject.gh.polls()).equal(1);
    should(report.written).deepEqual(['F1']);
    should(subject.stored().links.prs[0]?.checks).equal('passing');
    should(subject.stored().work?.stage).equal('built');
  });

  it('should leave a task alone whose spec asks for more, and one that is not at work, without writing', async () => {
    // Arrange
    const more = workSpecOf({ version: 1, markdown: '## Built check\n\nmerged green and the smoke test\n' });
    const subject = rig({
      cards: [
        work([mergedLink()], { work: { kind: 'make', stage: 'work', triage: triage(), spec: more } }),
        work([mergedLink({ url: prUrl(941), number: 941 })], {
          id: 'F2',
          work: { kind: 'make', stage: 'spec', triage: triage(), spec: SPEC },
        }),
      ],
      gh: new FakeGh(mergedGreen),
    });

    // Act
    const report = await subject.watcher.tick();

    // Assert
    should(report.written).not.containEql('F2');
    should(subject.stored().work?.stage).equal('work');
    should(subject.stored('F2').work?.stage).equal('spec');
  });

  it('should ask for a write once for a merged-green task whose spec does not ask for the build, then not again until the task changes', async () => {
    // Arrange
    const more = workSpecOf({ version: 1, markdown: '## Built check\n\nmerged green and the smoke test\n' });
    const asked: string[] = [];
    const subject = rig({
      cards: [
        work([mergedLink({ checksRevision: HEAD_SHA, headRefName: 'feat/pr-940' })], {
          work: { kind: 'make', stage: 'work', triage: triage(), spec: more },
        }),
      ],
      gh: new FakeGh(mergedGreen),
      board: service => ({
        snapshot: async () => await service.snapshot(),
        act: async (...parameters) => await service.act(...parameters),
        recordPullRequests: async (id, ...parameters) => {
          asked.push(id);
          return await service.recordPullRequests(id, ...parameters);
        },
      }),
    });

    // Act
    for (let index = 0; index < 3; index++) {
      subject.clock.ms += POLL_OPEN_MS * 2;
      await subject.watcher.tick();
    }

    // Assert: the first tick's write read the spec; the next two skipped it
    should(asked).deepEqual(['F1']);
    should(subject.stored().work?.stage).equal('work');
  });
});

describe('GitHubWatcher: more PRs than one query asks about (G9)', () => {
  const merged = (number: number): PrLink =>
    link(number, {
      state: 'merged',
      checks: 'passing',
      mergedAt: '2026-10-30T09:00:00Z',
      mergeSha: SHA,
      releasedIn: RELEASE,
      polledAt: NOW,
      createdAt: '2026-10-30T08:00:00Z',
    });
  const asked = (args: readonly string[]): number[] =>
    [...(field(args, 'query') ?? '').matchAll(/: pullRequest\(number: (\d+)\)/gu)].map(each => Number(each[1]));

  it('should reach an open PR behind fifty released PRs of Work tasks at work within a few polls, and every one of them', async () => {
    // Arrange: 50 merged and released PRs of make tasks at work (each polled until the task leaves work), then one open PR
    const cards = [
      ...Array.from({ length: MAX_PRS_PER_QUERY }, (_, index) =>
        withLinks([merged(index + 1)], {
          id: `F${String(index + 100)}`,
          laneId: 'doing',
          work: { kind: 'make', stage: 'work', triage: triage() },
        }),
      ),
      withLinks([link(MAX_PRS_PER_QUERY + 1, { state: 'open', polledAt: NOW })], { id: 'F1' }),
    ];
    const seen: number[][] = [];
    const subject = rig({
      cards,
      gh: new FakeGh((repo, args) => {
        seen.push(asked(args));
        return repoAnswer({ prs: {}, releases: [] })(repo);
      }),
    });

    // Act
    for (let tick = 0; tick < 3; tick++) {
      subject.clock.ms += POLL_IDLE_MS * 2;
      await subject.watcher.tick();
    }

    // Assert: each query is bounded, PR 51 was asked in the first three, and so was every other one
    should(seen.every(numbers => numbers.length <= MAX_PRS_PER_QUERY)).equal(true);
    should(seen.flat()).containEql(MAX_PRS_PER_QUERY + 1);
    should(new Set(seen.flat()).size).equal(MAX_PRS_PER_QUERY + 1);
  });

  it('should ask a find-out task’s merged and released PR no more: only a make task at work waits on its checks', async () => {
    // Arrange
    const subject = rig({
      cards: [withLinks([merged(7)], { laneId: 'doing', work: { kind: 'find-out', stage: 'work', triage: triage() } })],
      gh: new FakeGh(repoAnswer({ prs: {}, releases: [] })),
    });

    // Act
    const report = await subject.watcher.tick();

    // Assert
    should(report.polled).be.empty();
  });
});

/** What a test may watch or change in the watcher's batch: each cache or build write, and the settle (given the real one). */
interface BatchHooks {
  readonly record?: (id: string, cacheOnly: boolean) => void | Promise<void>;
  /** Called once a write has landed, still inside the batch. */
  readonly recorded?: (id: string, cacheOnly: boolean) => void;
  readonly settle?: (real: () => Promise<void>) => Promise<void>;
}

/** The board the watcher sees, with its batch on the real service's critical section; `hooks` look at every write and settle. */
const batching = (service: BoardService, hooks: BatchHooks = {}) => ({
  snapshot: async () => await service.snapshot(),
  act: async (...parameters: Parameters<BoardService['act']>) => await service.act(...parameters),
  recordPullRequests: async (...parameters: Parameters<BoardService['recordPullRequests']>) =>
    await service.recordPullRequests(...parameters),
  batch: async <T>(work: (batch: PrBatch) => Promise<T>): Promise<T> =>
    await service.githubBatch(
      async batch =>
        await work({
          recordPullRequests: async (id, update, seen, cacheOnly) => {
            await hooks.record?.(id, cacheOnly);
            const outcome = await batch.recordPullRequests(id, update, seen, cacheOnly);
            hooks.recorded?.(id, cacheOnly);
            return outcome;
          },
          settle: async () => await (hooks.settle ?? (async real => await real()))(batch.settle),
        }),
    ),
});

describe('GitHubWatcher: the clash queue is settled once a tick, not once a task', () => {
  const numbers = [940, 941, 942, 943];
  const cards = (): Task[] => numbers.map(number => withLinks([link(number)], { id: `F${number}` }));
  const answers = repoAnswer({ prs: Object.fromEntries(numbers.map(number => [number, prNode(number)])) });
  const offering = (
    calls: { settles: number; deferred: boolean[] },
    failure?: Error,
    failFirst = Number.POSITIVE_INFINITY,
  ) => ({
    board: (service: BoardService) =>
      batching(service, {
        record: (_id, cacheOnly) => void calls.deferred.push(cacheOnly),
        settle: async real => {
          calls.settles += 1;
          if (failure !== undefined && calls.settles <= failFirst) throw failure;
          await real();
        },
      }),
  });

  it('should write every changed task without settling and settle ONCE after the last write', async () => {
    const calls = { settles: 0, deferred: [] as boolean[] };
    const subject = rig({ cards: cards(), gh: new FakeGh(answers), ...offering(calls) });
    const report = await subject.watcher.tick();
    should(report.written).have.length(numbers.length);
    should(calls.deferred).deepEqual(numbers.map(() => true));
    should(calls.settles).equal(1);
  });

  it('should hand the event loop a turn every few changed tasks while it decides, and run without a host that lends one', async () => {
    const many = Array.from({ length: MAX_PRS_PER_QUERY }, (_, at) => 1000 + at);
    const everything = repoAnswer({ prs: Object.fromEntries(many.map(number => [number, prNode(number)])) });
    const tasks = (): Task[] => many.map(number => withLinks([link(number)], { id: `F${number}` }));
    let turns = 0;
    const lent = rig({
      cards: tasks(),
      gh: new FakeGh(everything),
      yieldToLoop: async () => {
        turns += 1;
      },
    });
    should((await lent.watcher.tick()).written).have.length(many.length);
    should(turns).equal(1);
    const bare = rig({ cards: tasks(), gh: new FakeGh(everything) });
    should((await bare.watcher.tick()).written).have.length(many.length);
  });

  it('should not settle a tick that wrote nothing', async () => {
    const calls = { settles: 0, deferred: [] as boolean[] };
    const subject = rig({ cards: [], ...offering(calls) });
    should((await subject.watcher.tick()).written).be.empty();
    should(calls.settles).equal(0);
  });

  it('should report a settle that failed once, and still report the writes it made', async () => {
    const calls = { settles: 0, deferred: [] as boolean[] };
    const subject = rig({ cards: cards(), gh: new FakeGh(answers), ...offering(calls, new Error('queue locked')) });
    should((await subject.watcher.tick()).written).have.length(numbers.length);
    should(subject.warnings).deepEqual(['GitHub watcher: could not settle the clash queue: queue locked']);
  });

  it('should leave each write to settle itself when the board offers no batch', async () => {
    const written: string[] = [];
    const subject = rig({
      cards: cards(),
      gh: new FakeGh(answers),
      board: service => ({
        snapshot: async () => await service.snapshot(),
        act: async (...parameters) => await service.act(...parameters),
        recordPullRequests: async (...parameters) => {
          written.push(parameters[0]);
          return await service.recordPullRequests(...parameters);
        },
      }),
    });
    should((await subject.watcher.tick()).written).have.length(numbers.length);
    should(written).deepEqual(numbers.map(number => `F${String(number)}`));
  });

  it('should retry a settle that failed on the next tick, though that tick writes nothing', async () => {
    const calls = { settles: 0, deferred: [] as boolean[] };
    const subject = rig({ cards: cards(), gh: new FakeGh(answers), ...offering(calls, new Error('busy'), 1) });
    should((await subject.watcher.tick()).written).have.length(numbers.length);
    should(calls.settles).equal(1);
    should(subject.warnings).have.length(1);
    subject.clock.ms += POLL_OPEN_MS * 2;
    should((await subject.watcher.tick()).written).be.empty();
    should(calls.settles).equal(2);
    subject.clock.ms += POLL_OPEN_MS * 2;
    await subject.watcher.tick();
    should(calls.settles).equal(2);
    should(subject.warnings).have.length(1);
  });
});

describe('GitHubWatcher: a build waits for the settled clash queue', () => {
  const x = (overrides: Partial<Task>): Task =>
    withLinks([link(940)], {
      laneId: 'doing',
      files: ['x.ts'],
      work: {
        kind: 'make',
        stage: 'work',
        triage: triage(),
        spec: workSpecOf({ version: 1, markdown: '## Built check\n\nmerged green\n' }),
      },
      ...overrides,
    });
  const settling = (service: BoardService) => batching(service);

  /** GPT r3 probe: F1 (earlier) holds #940 and #941, F2 holds #940 only; GitHub merges #940 green, #941 stays open: F2 must wait on F1. */
  const pair = (second: Partial<Task> = {}): Task[] => [
    x({
      id: 'F1',
      createdAt: '2026-10-30T07:00:00Z',
      links: { prs: [link(940), link(941)], branch: null, commits: [], docs: [] },
    }),
    x({ id: 'F2', createdAt: '2026-10-30T07:30:00Z', ...second }),
  ];
  const half = repoAnswer({
    prs: { 940: prNode(940, { state: 'MERGED', rollup: 'SUCCESS' }), 941: prNode(941) },
    releases: [],
  });
  const waitsOnF1 = (subject: Rig): void => {
    should(subject.stored('F2').work?.stage).equal('work');
    should(subject.stored('F2').dependsOn.map(dependency => dependency.task.id)).deepEqual(['F1']);
    should(subject.stored('F1').work?.stage).equal('work');
  };

  it('should keep a later task that claims the same file at work, waiting on the earlier one, when both merge in one tick', async () => {
    const subject = rig({ cards: pair(), gh: new FakeGh(half), board: settling });
    await subject.watcher.tick();
    waitsOnF1(subject);
  });

  it('should run no build check in a tick whose settle failed, and keep the wait once a later tick settles', async () => {
    let failures = 1;
    const subject = rig({
      cards: pair(),
      gh: new FakeGh(half),
      board: service =>
        batching(service, {
          settle: async real => {
            if (failures-- > 0) throw new Error('temporary error');
            await real();
          },
        }),
    });
    await subject.watcher.tick();
    should(subject.stored('F2').work?.stage).equal('work');
    should(subject.warnings).have.length(1);
    subject.clock.ms += POLL_OPEN_MS * 2;
    await subject.watcher.tick();
    waitsOnF1(subject);
  });

  it('should judge a build on the live row: a task moved to work after the snapshot still waits', async () => {
    const early = x({
      id: 'F1',
      createdAt: '2026-10-30T07:00:00Z',
      links: { prs: [link(940), link(941)], branch: null, commits: [], docs: [] },
    });
    const late = x({
      id: 'F2',
      createdAt: '2026-10-30T07:30:00Z',
      work: {
        kind: 'make',
        stage: 'spec',
        triage: triage(),
        spec: workSpecOf({ version: 1, markdown: '## Built check\n\nmerged green\n' }),
      },
    });
    const subject = rig({
      cards: [early, late],
      gh: new FakeGh(half),
      board: service =>
        batching(service, {
          record: id => {
            // a concurrent write moves F2 to work after the tick read the board, before F1's cache write
            if (id === 'F1') subject.store.cards.set('F2', x({ id: 'F2', createdAt: late.createdAt }));
          },
        }),
    });
    await subject.watcher.tick();
    waitsOnF1(subject);
  });

  it('should write every changed task cache-only first, settle, then ask the one that may build', async () => {
    const order: string[] = [];
    const subject = rig({
      cards: [x({ id: 'F1' }), withLinks([link(941)], { id: 'F2' })],
      gh: new FakeGh(
        repoAnswer({
          prs: { 940: prNode(940, { state: 'MERGED', rollup: 'SUCCESS' }), 941: prNode(941) },
          releases: [],
        }),
      ),
      board: service =>
        batching(service, {
          record: (id, cacheOnly) => void order.push(`write ${id}${cacheOnly ? ' (cache-only)' : ''}`),
          settle: async real => {
            order.push('settle');
            await real();
          },
        }),
    });
    await subject.watcher.tick();
    should(order).deepEqual(['write F1 (cache-only)', 'write F2 (cache-only)', 'settle', 'write F1', 'settle']);
    should(subject.stored('F1').work?.stage).equal('built');
  });
});

describe('GitHubWatcher: no other write is admitted between its cache writes and its settle', () => {
  const OWNER = { kind: 'owner' } as const;
  const x = (overrides: Partial<Task>): Task =>
    withLinks([link(940)], {
      laneId: 'doing',
      files: ['x.ts'],
      work: {
        kind: 'make',
        stage: 'work',
        triage: triage(),
        spec: workSpecOf({ version: 1, markdown: '## Built check\n\nmerged green\n' }),
      },
      ...overrides,
    });
  /** F1 (earlier) holds #940 and #941, F2 holds #940: GitHub merges #940 green and leaves #941 open, so F2 must wait on F1. */
  const pair = (): Task[] => [
    x({
      id: 'F1',
      createdAt: '2026-10-30T07:00:00Z',
      links: { prs: [link(940), link(941)], branch: null, commits: [], docs: [] },
    }),
    x({ id: 'F2', createdAt: '2026-10-30T07:30:00Z' }),
  ];
  const half = repoAnswer({
    prs: { 940: prNode(940, { state: 'MERGED', rollup: 'SUCCESS' }), 941: prNode(941) },
    releases: [],
  });
  const waitsOnF1 = (subject: Rig): void => {
    should(subject.stored('F2').work?.stage).equal('work');
    should(subject.stored('F2').dependsOn.map(dependency => dependency.task.id)).deepEqual(['F1']);
  };
  /** The Work service on the same board and the same sections as the rig's board service. */
  const workOn = (subject: Rig, service: BoardService) =>
    new WorkService(
      {
        store: subject.store,
        lanes: subject.ports.lanes,
        clock: subject.ports.clock,
        names: subject.ports.names,
        machineId: subject.ports.machineId,
        serial: subject.ports.serial,
        valid: requireValidTask,
        actorOf: caller => actorOf(caller, subject.ports.names),
      },
      service,
    );
  const refusalOf = async (move: Promise<unknown>): Promise<string> => {
    try {
      await move;
    } catch (error) {
      return error instanceof BoardError ? error.code : String(error);
    }
    return 'accepted';
  };

  it('should refuse a Work move to built, made right after the first cache write, while the queue still owes the wait', async () => {
    let moving: Promise<string> | undefined;
    let service: BoardService | undefined;
    const work = (): WorkService => workOn(subject, service as BoardService);
    const subject: Rig = rig({
      cards: pair(),
      gh: new FakeGh(half),
      exclusive: true,
      board: held => {
        service = held;
        return batching(held, {
          recorded: id => {
            // the owner's ordinary move arrives the moment F1's PR write has returned, before F2 is looked at
            if (id === 'F1' && moving === undefined)
              moving = refusalOf(work().move('F2', { stage: 'built', reason: 'Manual check passed' }, OWNER));
          },
        });
      },
    });
    await subject.watcher.tick();
    should(await moving).equal('blocked-by');
    waitsOnF1(subject);
  });

  it('should settle first, and refuse, a Work move that arrives while a failed settle is still owed', async () => {
    let failures = 1;
    let service: BoardService | undefined;
    const work = (): WorkService => workOn(subject, service as BoardService);
    const subject: Rig = rig({
      cards: pair(),
      gh: new FakeGh(half),
      exclusive: true,
      board: held => {
        service = held;
        return batching(held, {
          settle: async real => {
            if (failures-- > 0) throw new Error('temporary error');
            await real();
          },
        });
      },
    });
    await subject.watcher.tick();
    should(subject.warnings).have.length(1);
    should(subject.stored('F2').dependsOn).be.empty();
    should(await refusalOf(work().move('F2', { stage: 'built', reason: 'Manual check passed' }, OWNER))).equal(
      'blocked-by',
    );
    waitsOnF1(subject);
  });

  it('should admit a Work move that nothing holds back, inside the same section', async () => {
    let service: BoardService | undefined;
    const work = (): WorkService => workOn(subject, service as BoardService);
    const subject: Rig = rig({
      cards: [x({ id: 'F1', files: [] })],
      exclusive: true,
      board: held => {
        service = held;
        return batching(held);
      },
    });
    should(await refusalOf(work().move('F1', { stage: 'built', reason: 'Manual check passed' }, OWNER))).equal(
      'accepted',
    );
    should(subject.stored('F1').work?.stage).equal('built');
  });
});

describe('GitHubWatcher: a tick that changes nothing the clash queue judges reads the open board no more', () => {
  class CountingStore extends MemoryBoardStore {
    reads = 0;
    override async read(...parameters: Parameters<MemoryBoardStore['read']>): ReturnType<MemoryBoardStore['read']> {
      this.reads += 1;
      return await super.read(...parameters);
    }
  }
  const make = (overrides: Partial<Task>): Task =>
    withLinks([link(940)], {
      laneId: 'doing',
      work: {
        kind: 'make',
        stage: 'work',
        triage: triage(),
        spec: workSpecOf({ version: 1, markdown: '## Built check\n\nmerged green\n' }),
      },
      ...overrides,
    });
  const merged = repoAnswer({ prs: { 940: prNode(940, { state: 'MERGED', rollup: 'SUCCESS' }) }, releases: [] });
  const idleTickReads = async (cards: Task[]): Promise<number> => {
    const stores: CountingStore[] = [];
    const subject = rig({
      cards,
      gh: new FakeGh(merged),
      makeStore: held => {
        const store = new CountingStore(held);
        stores.push(store);
        return store;
      },
      board: service => batching(service),
    });
    await subject.watcher.tick();
    subject.clock.ms += 1;
    const before = (stores[0] as CountingStore).reads;
    await subject.watcher.tick();
    return (stores[0] as CountingStore).reads - before;
  };

  it('should read no more for a make task that merged green and waits on a dependency than for a board with none', async () => {
    const helper = make({ id: 'F1', links: { prs: [link(941)], branch: null, commits: [], docs: [] } });
    const waiting = make({
      id: 'F2',
      dependsOn: [{ task: { id: 'F1' }, kind: 'blocked-by', until: 'done-after' }] as never,
    });
    const alone = await idleTickReads([helper]);
    const withWaiting = await idleTickReads([helper, waiting]);
    should(withWaiting).equal(alone);
  });
});
