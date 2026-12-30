/**
 * THE GITHUB WATCHER (`board-design.md` §3.1 items 4 and 7): polls GitHub for the PRs on the board, links
 * the ones a task's work opened, and moves tasks on the facts — opened, ready, checks, merged, released,
 * and running on this machine.
 *
 * The daemon has no public endpoint, so GitHub cannot call it; the watcher asks instead, through the host's
 * own `gh` (see `ports.ts`). One tick:
 *
 *   1. reads the board as stored, and the repository each registered project's `origin` names;
 *   2. gathers, per repository, the linked PRs GitHub can still change and the branches a task's work is on
 *      (the task's `links.branch`, and the branch its assignee's folder has checked out);
 *   3. polls each repository that is DUE — one GraphQL query for all of it — and schedules its next poll a
 *      minute out while it has an open PR, ten minutes out when it has none;
 *   4. looks for the first release containing each merge (`releases.ts`), at a bounded number of compares;
 *   5. writes each task that changed through `BoardService.recordPullRequests`, as the daemon, and queues
 *      nothing is told here: `lib/pulls` says after every tick what is true now;
 *   6. refiles the Unfiled tasks that belong on a project's board (`unfiled.ts`): a PR in its repository, or
 *      the folder the task's ferret works in.
 *
 * Auto-link from a session (its branch, its own `gh pr create`) applies only when that session is the
 * assignee of exactly ONE task still before shipping: a lead assigned to forty tasks opens PRs for all of
 * them, and which task a PR belongs to is then not the watcher's to guess.
 *
 * `gh` missing or signed out: every task's PR state simply stays where it is (`unknown` for a new link),
 * the board's diagnostics hear it ONCE, and the watcher looks again at the idle pace. It never throws out
 * of a tick; a failure is reported and the next tick runs.
 */
import type { ArchivedBoards } from '../board/archived.ts';
import { type Task, formatTaskRef, prUrlParts, type ReleasedIn, taskRevision } from '../../../contract/index.ts';
import {
  applyPrUpdate,
  type BoardDiagnostics,
  BoardIndex,
  effectiveAssignee,
  type PrBatch,
  type PrObservation,
  type PrUpdate,
  type PrUpdateOutcome,
} from '../board/index.ts';
import { isDoneDue } from '../work/lead-done.ts';
import type { Followed, PullWatch, Seen } from '../pulls/looks.ts';
import type { FerretTranscriptTail } from '../board/transcript-events.ts';
import {
  isIssueCard,
  isLinkable,
  isFailedWithPull,
  isSettled,
  isWatched,
  jittered,
  MAX_COMPARES_PER_TICK,
  MAX_REPOSITORIES_PER_TICK,
  needsPollFor,
  PROJECT_REMOTES_TTL_MS,
  pollDelay,
  prKey,
  repoKey,
  SHARED_BRANCHES,
  WATCH_FIRST_TICK_MS,
  WATCH_TICK_MS,
} from './plan.ts';
import type {
  GhOutcome,
  GhRunner,
  ProjectFolders,
  FerretFolders,
  WatchedBoard,
  WatcherClock,
  WorkingCopies,
} from './ports.ts';
import {
  MAX_PRS_PER_QUERY,
  parseRepositoryAnswer,
  pollArguments,
  type RepositoryAnswer,
  type RepositoryPoll,
} from './query.ts';
import { compareArguments, MAX_COMPARES_PER_PR, releaseCandidates, releasedIn, tagContains } from './releases.ts';
import { createdPrUrls, TRANSCRIPT_EVENTS_SCANNED } from './transcript.ts';
import { type ProjectRemote, readProjectRemotes, type UnfiledRefiler } from './unfiled.ts';
import { prHistory, reassociation, samePr } from '../../../contract/pr-selection.ts';

/** Waits `ms` on the kernel clock; rejects once `signal` aborts. */
export type WatchSleep = (ms: number, signal: AbortSignal) => Promise<void>;

export interface GitHubWatcherPorts {
  readonly board: WatchedBoard;
  readonly gh: GhRunner;
  readonly copies: WorkingCopies;
  readonly sessions: FerretFolders;
  readonly projects: ProjectFolders;
  readonly transcripts: FerretTranscriptTail;
  /** Says after every look what is true of each pull request, and carries out what a lead said for a merge. */
  readonly pulls: PullWatch;
  readonly clock: WatcherClock;
  readonly diagnostics: BoardDiagnostics;
  /** The Unfiled board's refile step, handed the projects' repositories this tick read. */
  readonly unfiled: Pick<UnfiledRefiler, 'run'>;
  /** Which boards are archived (read-only): their tasks are left out of the watch, so their repositories stop being polled. Absent: none is. */
  readonly archived?: ArchivedBoards;
  /** The tasks that failed with a pull request still open: no read of the open tasks has them. Absent: none is looked at. */
  readonly failedTasks?: () => Promise<readonly Task[]>;
  /** Branches of tasks that were joined into this one: a pull request from one of them is this task's now. Absent: none. */
  readonly joinedBranches?: () => Promise<
    ReadonlyMap<string, readonly { readonly from: string; readonly branch: string }[]>
  >;
}

/** What one tick did, for tests and for an operator who asks. */
export interface WatchReport {
  /** The repositories polled, as `owner/name`. */
  readonly polled: readonly string[];
  /** The tasks written. */
  readonly written: readonly string[];
  /** The tasks refiled. */
  readonly refiled: readonly string[];
  /** Whether GitHub could be reached at all this tick. */
  readonly reachable: boolean;
}

/** A branch a task's work is on, in one repository, and how the watcher knows. */
interface BranchCandidate {
  readonly repo: string;
  readonly branch: string;
  readonly because: string;
}

interface TaskCandidates {
  readonly branches: readonly BranchCandidate[];
  readonly createdUrls: readonly { readonly url: string; readonly because: string }[];
}

export const GH_MISSING_WARNING =
  'GitHub watcher: `gh` is not installed on this host, so PR state on the board stays unknown; install the GitHub CLI (see `fy doctor`)';
export const ghSignedOutWarning = (detail: string): string =>
  `GitHub watcher: \`gh\` is not signed in (${detail}), so PR state on the board stays unknown; run \`gh auth login\``;

const NO_CANDIDATES: TaskCandidates = { branches: [], createdUrls: [] };

/** How many changed tasks the watcher decides before it hands the event loop a turn (each is a fraction of a millisecond of work). */
const CHANGES_PER_SLICE = 32;

/** One task's update this tick decided to write. */
interface Change {
  readonly task: Task;
  readonly update: PrUpdate;
}

/** Whether an update brings the word of a merge or a close the task does not have yet. */
const bringsMerge = ({ task, update }: Change): boolean =>
  update.observed.some(
    pr => pr.state !== 'open' && prHistory(task).find(each => samePr(each.url, pr.url))?.state !== pr.state,
  );

/** What one look found, as `lib/pulls` reads it: `tasks` as they are now, `before` as they were when it began. */
const seenOf = (
  tasks: readonly Task[],
  before: readonly Task[],
  answers: ReadonlyMap<string, RepositoryAnswer>,
): Seen => {
  const answered = new Map<string, NonNullable<ReturnType<Seen['answered']['get']>>>();
  for (const { prs, branches, talk } of answers.values())
    for (const { number, observation } of [...[...branches.values()].flat(), ...prs.values()]) {
      const repo = prUrlParts(observation.url)?.repo;
      const said = talk.get(number);
      if (repo !== undefined)
        answered.set(prKey(repo, number), { pr: observation, ...(said === undefined ? {} : { talk: said }) });
    }
  return {
    tasks,
    before: new Map(
      before.flatMap(task =>
        prHistory(task).map(
          pr =>
            [prKey(pr.repo, pr.number), { state: pr.state, checks: pr.checks, asked: pr.polledAt !== null }] as const,
        ),
      ),
    ),
    answered,
  };
};

/** What a task's ferret's folder and transcript showed: the branch checked out, the `gh pr create` URLs. */
interface FerretWork {
  readonly branch: { readonly repo: string; readonly branch: string } | null;
  readonly urls: readonly string[];
}

const NO_WORK: FerretWork = { branch: null, urls: [] };

/** What GitHub says when it wants to be left alone for a while. */
const RATE_LIMITED = /rate limit|HTTP 429|abuse detection/iu;

const detail = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class GitHubWatcher {
  /** When each repository (case-folded) is next due. Forgotten on restart, so a fresh daemon polls at once. */
  private readonly due = new Map<string, number>();
  /** PRs (`owner/name#n`, case-folded) already asked about once while their state was unknown. */
  private readonly looked = new Set<string>();
  /** Per repository, how far round its PRs the polls have gone (see {@link window}): what a poll that cannot ask about all of them resumes from. */
  private readonly offset = new Map<string, number>();
  /** Release tags already known NOT to contain a merge, keyed `repo#sha`: each pair is compared once. */
  private readonly notIn = new Map<string, Set<string>>();
  /** How often in a row a repository (or `gh` itself) gave no answer. */
  private readonly missed = new Map<string, number>();
  /** The keys warned about, so each problem is reported once until it clears. */
  private readonly warned = new Set<string>();
  /** Per task: what its ferret's work showed at the transcript stamp it was read at. Bounded by the linkable tasks. */
  private readonly worked = new Map<
    Task['id'],
    { readonly session: string; readonly stamp: string; readonly work: FerretWork }
  >();
  private remotes: { readonly at: number; readonly projects: readonly ProjectRemote[] } | undefined;
  /** A settle of the clash queue a tick owes: set when it failed, retried on every tick until it succeeds (the writes it follows are already stored). */
  private owed = false;
  /** The signal of the run in flight: the job's, aborted when the daemon stops. */
  private aborting: AbortSignal | undefined;

  constructor(private readonly ports: GitHubWatcherPorts) {}

  private get stopped(): boolean {
    return this.aborting?.aborted === true;
  }

  /**
   * The watch, as one long run of its job: a first tick {@link WATCH_FIRST_TICK_MS} after start, then one every
   * {@link WATCH_TICK_MS}, each delay jittered and each waited AFTER the last tick has finished, so two never overlap.
   * Returns once `signal` aborts: no tick starts after it, and one already running writes nothing more.
   */
  async watch(signal: AbortSignal, sleep: WatchSleep): Promise<void> {
    let delay = jittered(WATCH_FIRST_TICK_MS, this.ports.clock.random());
    while (!signal.aborted) {
      try {
        await sleep(delay, signal);
      } catch (error) {
        if (signal.aborted) return;
        throw error;
      }
      if (signal.aborted) return;
      await this.run(signal);
      delay = jittered(WATCH_TICK_MS, this.ports.clock.random());
    }
  }

  /**
   * One tick that never rejects, as the job runs it: when `signal` aborts, no further task is written and the Unfiled
   * refile is skipped. A failure is reported to the board's diagnostics.
   */
  async run(signal?: AbortSignal): Promise<WatchReport | null> {
    this.aborting = signal;
    try {
      return await this.tick();
    } catch (error) {
      this.ports.diagnostics.warn(`GitHub watcher: a tick failed: ${detail(error)}`);
      return null;
    } finally {
      this.aborting = undefined;
    }
  }

  /** One look at GitHub and the board (see the file header). */
  async tick(): Promise<WatchReport> {
    const { cards } = await this.ports.board.snapshot('open');
    const failed = (await this.ports.failedTasks?.()) ?? [];
    const open = new Set(cards.map(task => task.id));
    const tasks = failed.length === 0 ? cards : [...cards, ...failed.filter(task => !open.has(task.id))];
    const nowMs = Date.parse(this.ports.clock.now());
    const watched = await this.unarchived(
      tasks.filter(task => (isWatched(task) && !isSettled(task)) || isFailedWithPull(task)),
    );
    const projects = await this.projectRemotes(nowMs);
    const candidates = await this.candidates(watched, projects);
    const followed = await this.ports.pulls.followed();
    const polls = this.polls(watched, candidates, followed);
    const fresh = this.freshRepositories(watched);
    const { answers, reachable, polled } = await this.poll(polls, nowMs, fresh);
    // How many tasks hold each PR: one that only THIS task holds, under an older spec version, may be linked again for the spec that stands.
    const holders = new Map<string, number>();
    tasks.forEach(task => {
      for (const key of new Set(prHistory(task).map(pr => prKey(pr.repo, pr.number))))
        holders.set(key, (holders.get(key) ?? 0) + 1);
    });
    const claimed = new Set(holders.keys());
    const budget = { compares: MAX_COMPARES_PER_TICK };
    const written: string[] = [];
    const index = new BoardIndex(tasks, '');
    // WHAT to write is decided first, with every GitHub read behind it; the writes then run as ONE critical section (`board.batch`).
    const changes: Change[] = [];
    const latest = new Map(watched.map(task => [task.id, task]));
    for (const task of watched) {
      if (this.stopped) break;
      const update = await this.updateFor(
        task,
        candidates.get(task.id) ?? NO_CANDIDATES,
        answers,
        claimed,
        holders,
        budget,
      );
      if (!this.wouldChange(task, update, index)) continue;
      changes.push({ task, update });
      // The deciding no longer waits on a write between tasks, so the event loop is handed a turn every few: a slice stays short.
      if (changes.length % CHANGES_PER_SLICE === 0) await this.ports.clock.yieldToLoop?.();
    }
    await this.ports.pulls.owe(changes.filter(bringsMerge).map(({ task }) => task.id));
    const wrote = new Set<string>();
    const board = this.ports.board;
    if (board.batch === undefined) {
      // A board that cannot batch settles every write itself (a kept done there reads the queue that write just settled).
      for (const { task, update } of changes) {
        if (this.stopped) break;
        const outcome = await this.write(task, seen => board.recordPullRequests(task.id, update, seen));
        if (outcome === undefined || outcome.task === null) continue;
        wrote.add(task.id);
        latest.set(task.id, outcome.task);
      }
    } else if (!this.stopped && (changes.length > 0 || this.owed)) {
      for (const task of await board.batch(batch => this.batched(batch, changes, wrote))) latest.set(task.id, task);
    }
    written.push(...wrote);
    if (!this.stopped) await this.ports.pulls.look(seenOf([...latest.values()], watched, answers));
    const refiled = this.stopped ? [] : await this.ports.unfiled.run(projects);
    return { polled, written, refiled, reachable };
  }

  // -------------------------------------------------------------------------------------------------
  // Gathering
  // -------------------------------------------------------------------------------------------------

  /**
   * The tasks whose board is not archived. An archived board is read-only and the board's write skips it, so its PRs would never
   * update and `needsPoll` would keep their repositories in every poll for ever. A board that cannot be asked about counts as open.
   */
  private async unarchived(tasks: readonly Task[]): Promise<readonly Task[]> {
    const archived = this.ports.archived;
    if (archived === undefined) return tasks;
    const names = new Map(
      await Promise.all(
        [...new Set(tasks.map(task => task.projectId))].map(
          async projectId => [projectId, await archived(projectId).catch(() => undefined)] as const,
        ),
      ),
    );
    return tasks.filter(task => names.get(task.projectId) === undefined);
  }

  /** Each registered project's repository, read again after {@link PROJECT_REMOTES_TTL_MS}. */
  private async projectRemotes(nowMs: number): Promise<readonly ProjectRemote[]> {
    if (this.remotes !== undefined && nowMs - this.remotes.at < PROJECT_REMOTES_TTL_MS) return this.remotes.projects;
    const listed = await this.ports.projects.projects().catch((error: unknown) => {
      this.warnOnce('projects', `GitHub watcher: could not list the projects: ${detail(error)}`);
      return [];
    });
    const projects = await readProjectRemotes({ projects: async () => listed }, this.ports.copies);
    this.remotes = { at: nowMs, projects };
    return projects;
  }

  /** The branches and `gh pr create` URLs each linkable task's work points at. */
  private async candidates(
    watched: readonly Task[],
    projects: readonly ProjectRemote[],
  ): Promise<ReadonlyMap<string, TaskCandidates>> {
    const linkable = watched.filter(task => isLinkable(task));
    const assigned = new Map<string, number>();
    for (const task of linkable) {
      // A card made from an issue is held by a ferret that is working on something else: it never counts toward that ferret's cards.
      if (isIssueCard(task)) continue;
      const session = effectiveAssignee(task);
      assigned.set(session, (assigned.get(session) ?? 0) + 1);
    }
    const joined = await this.ports.joinedBranches?.().catch((error: unknown) => {
      this.warnOnce('joined', `GitHub watcher: the branches of joined tasks could not be read: ${detail(error)}`);
      return undefined;
    });
    const found = new Map<string, TaskCandidates>();
    const looked = new Set<Task['id']>();
    for (const task of linkable) {
      const session = effectiveAssignee(task);
      const projectRepo = projects.find(project => project.id === task.projectId)?.repo ?? null;
      const named = [projectRepo, ...prHistory(task).map(pr => pr.repo)].filter(
        (repo): repo is string => repo !== null,
      );
      const repos = [...new Map(named.map(repo => [repoKey(repo), repo] as const)).values()];
      const branches: BranchCandidate[] =
        task.links.branch === null || SHARED_BRANCHES.has(task.links.branch)
          ? []
          : repos.map(repo => ({
              repo,
              branch: task.links.branch as string,
              because: `its head branch ${task.links.branch as string} is the task's branch`,
            }));
      for (const { from, branch } of joined?.get(task.id) ?? [])
        if (!SHARED_BRANCHES.has(branch))
          for (const repo of repos)
            branches.push({
              repo,
              branch,
              because: `its head branch ${branch} is the branch of &${from}, which was joined into it`,
            });
      // A task that already has its PR needs no guess at one: its ferret's folder and transcript are not looked at.
      const own = !isIssueCard(task) && assigned.get(session) === 1 && prHistory(task).length === 0;
      if (own) looked.add(task.id);
      const work = own ? await this.ferretWork(task.id, session) : NO_WORK;
      if (work.branch !== null) {
        branches.push({
          ...work.branch,
          because: `its head branch ${work.branch.branch} is checked out where ${session} works`,
        });
      }
      const createdUrls = work.urls.map(url => ({ url, because: `${session} opened it with gh pr create` }));
      if (branches.length > 0 || createdUrls.length > 0) found.set(task.id, { branches, createdUrls });
    }
    // Forget a task this tick did not look at, so what is remembered is bounded by the live tasks.
    for (const id of this.worked.keys()) if (!looked.has(id)) this.worked.delete(id);
    return found;
  }

  /**
   * What a task's ferret did: the branch its folder has checked out and the PRs its transcript says it opened. Read again
   * (the transcript tail and two `git` spawns) only when the transcript's stamp moved since the last tick; a transcript
   * from a port that offers no stamp is read every tick, as before.
   */
  private async ferretWork(task: Task['id'], session: string): Promise<FerretWork> {
    const offered = this.ports.transcripts.stamp !== undefined;
    // No proved transcript is a stamp of its own (''): it changes the moment one is proved.
    const stamp = offered ? ((await this.ports.transcripts.stamp?.(session).catch(() => undefined)) ?? '') : undefined;
    const known = this.worked.get(task);
    if (stamp !== undefined && known?.session === session && known.stamp === stamp) return known.work;
    const work: FerretWork = { branch: await this.ferretBranch(session), urls: await this.createdBy(session) };
    if (stamp === undefined) this.worked.delete(task);
    else this.worked.set(task, { session, stamp, work });
    return work;
  }

  /** The repository and branch a session's folder has checked out, when it is a branch of its own. */
  private async ferretBranch(ferret: string): Promise<{ readonly repo: string; readonly branch: string } | null> {
    const cwd = await this.ports.sessions.cwdOf(ferret).catch(() => null);
    if (cwd === null) return null;
    const [repo, branch] = await Promise.all([this.ports.copies.repositoryOf(cwd), this.ports.copies.branchOf(cwd)]);
    return repo === null || branch === null || SHARED_BRANCHES.has(branch) ? null : { repo, branch };
  }

  /** The PRs a session opened with its own `gh pr create`, from the newest part of its transcript. */
  private async createdBy(ferret: string): Promise<readonly string[]> {
    const tail = await this.ports.transcripts.tail(ferret, TRANSCRIPT_EVENTS_SCANNED).catch(() => undefined);
    return tail?.kind === 'read' ? createdPrUrls(tail.events) : [];
  }

  /** What each repository will be asked: its linked PRs that can change, and the branches to look for. */
  private polls(
    watched: readonly Task[],
    candidates: ReadonlyMap<string, TaskCandidates>,
    followed: readonly Followed[],
  ): ReadonlyMap<string, RepositoryPoll> {
    const polls = new Map<
      string,
      { repo: string; numbers: Set<number>; branches: Set<string>; talk: Set<number>; releases: boolean }
    >();
    const entry = (repo: string) => {
      const key = repoKey(repo);
      const existing = polls.get(key);
      if (existing !== undefined) return existing;
      const created = {
        repo,
        numbers: new Set<number>(),
        branches: new Set<string>(),
        talk: new Set<number>(),
        releases: false,
      };
      polls.set(key, created);
      return created;
    };
    for (const task of watched) {
      for (const pr of prHistory(task).filter(each => needsPollFor(task, each))) {
        const poll = entry(pr.repo);
        poll.numbers.add(pr.number);
        if (pr.state !== 'open') poll.releases = true;
      }
      for (const candidate of candidates.get(task.id)?.branches ?? [])
        entry(candidate.repo).branches.add(candidate.branch);
    }
    for (const { repo, number, talk } of followed) {
      const poll = entry(repo);
      poll.numbers.add(number);
      if (talk) poll.talk.add(number);
    }
    for (const key of this.offset.keys()) if (!polls.has(key)) this.offset.delete(key);
    return new Map(
      [...polls].map(([key, poll]) => [
        key,
        {
          repo: poll.repo,
          numbers: this.window(key, [...poll.numbers]),
          branches: [...poll.branches],
          talk: [...poll.talk],
          releases: poll.releases,
        },
      ]),
    );
  }

  /**
   * The PRs one query asks about: all of them while they fit, else the next {@link MAX_PRS_PER_QUERY} in number order from
   * where the last poll of this repository stopped, round and round — so an open PR or a pending merge behind fifty others is
   * asked after at most a few polls, never starved by PRs that need asking about less (a released PR of a Work task).
   */
  private window(key: string, numbers: readonly number[]): readonly number[] {
    if (numbers.length <= MAX_PRS_PER_QUERY) return numbers;
    const sorted = numbers.toSorted((left, right) => left - right);
    const start = (this.offset.get(key) ?? 0) % sorted.length;
    return [...sorted, ...sorted].slice(start, start + MAX_PRS_PER_QUERY);
  }

  // -------------------------------------------------------------------------------------------------
  // Polling
  // -------------------------------------------------------------------------------------------------

  /**
   * The repositories with a linked PR nobody has asked GitHub about yet, and those PRs: a repository is
   * polled at once rather than when its cadence next comes round, so a PR linked after it merged moves its
   * task within one tick. Each PR gets that one early look, whatever GitHub answers.
   */
  private freshRepositories(watched: readonly Task[]): ReadonlyMap<string, readonly string[]> {
    const fresh = new Map<string, string[]>();
    for (const task of watched) {
      for (const pr of prHistory(task)) {
        const key = prKey(pr.repo, pr.number);
        if (pr.state !== 'unknown' || this.looked.has(key)) continue;
        const repository = repoKey(pr.repo);
        const asked = fresh.get(repository);
        if (asked === undefined) fresh.set(repository, [key]);
        else asked.push(key);
      }
    }
    return fresh;
  }

  /** Polls the repositories that are due, at most {@link MAX_REPOSITORIES_PER_TICK} of them, longest-waiting first. */
  private async poll(
    polls: ReadonlyMap<string, RepositoryPoll>,
    nowMs: number,
    fresh: ReadonlyMap<string, readonly string[]>,
  ): Promise<{ answers: Map<string, RepositoryAnswer>; reachable: boolean; polled: string[] }> {
    const answers = new Map<string, RepositoryAnswer>();
    const polled: string[] = [];
    // A repository name that is not `owner/name` cannot be asked about at all, so it takes no slot.
    const due = [...polls]
      .flatMap(([key, poll]) => {
        const args = pollArguments(poll);
        return args === null || ((this.due.get(key) ?? 0) > nowMs && !fresh.has(key)) ? [] : [{ key, poll, args }];
      })
      .toSorted((left, right) => (this.due.get(left.key) ?? 0) - (this.due.get(right.key) ?? 0))
      .slice(0, MAX_REPOSITORIES_PER_TICK);
    for (const { key, poll, args } of due) {
      if (this.stopped) break;
      const outcome = await this.ports.gh.run(args);
      for (const asked of fresh.get(key) ?? []) this.looked.add(asked);
      if (this.unreachable(outcome)) {
        for (const pending of polls.keys()) this.due.set(pending, nowMs + this.again('gh'));
        return { answers, reachable: false, polled };
      }
      polled.push(poll.repo);
      const answer =
        outcome.kind === 'ok' || outcome.kind === 'failed' ? parseRepositoryAnswer(outcome.stdout, poll) : null;
      if (answer === null) {
        const why = outcome.kind === 'failed' ? outcome.detail : 'GitHub answered with no repository';
        this.warnOnce(`repo:${key}`, `GitHub watcher: could not poll ${poll.repo}: ${why}`);
        this.due.set(key, nowMs + this.again(key, outcome.kind === 'failed' && RATE_LIMITED.test(outcome.detail)));
        continue;
      }
      this.warned.delete(`repo:${key}`);
      this.missed.delete(key);
      this.missed.delete('gh');
      this.offset.set(key, (this.offset.get(key) ?? 0) + poll.numbers.length);
      answers.set(key, answer);
      const open = [...answer.prs.values(), ...[...answer.branches.values()].flat()].some(
        pr => pr.observation.state === 'open',
      );
      this.due.set(key, nowMs + pollDelay(open, this.ports.clock.random()));
    }
    return { answers, reachable: true, polled };
  }

  /** How long until it is asked again after no answer: soon at first and longer each time, so a short outage costs no ten minutes. GitHub's own limit waits its whole time. */
  private again(key: string, isLimited = false): number {
    const times = this.missed.get(key) ?? 0;
    this.missed.set(key, times + 1);
    return pollDelay(false, this.ports.clock.random(), isLimited ? undefined : times);
  }

  /** Whether an outcome says GitHub cannot be reached from this host at all; warns once if so. */
  private unreachable(outcome: GhOutcome): boolean {
    if (outcome.kind === 'missing') {
      this.warnOnce('gh', GH_MISSING_WARNING);
      return true;
    }
    if (outcome.kind === 'unauthenticated') {
      this.warnOnce('gh', ghSignedOutWarning(outcome.detail));
      return true;
    }
    this.warned.delete('gh');
    return false;
  }

  // -------------------------------------------------------------------------------------------------
  // Per task
  // -------------------------------------------------------------------------------------------------

  /** One task's update from this tick's answers: what was observed, what to link, which releases were found. */
  private async updateFor(
    task: Task,
    candidates: TaskCandidates,
    answers: ReadonlyMap<string, RepositoryAnswer>,
    claimed: Set<string>,
    holders: ReadonlyMap<string, number>,
    budget: { compares: number },
  ): Promise<PrUpdate> {
    const observed: PrObservation[] = [];
    const link: { url: string; because: string }[] = [];
    for (const pr of prHistory(task)) {
      const polled = answers.get(repoKey(pr.repo))?.prs.get(pr.number);
      if (polled !== undefined) observed.push({ ...polled.observation, url: pr.url });
    }
    for (const candidate of candidates.branches) {
      for (const pr of answers.get(repoKey(candidate.repo))?.branches.get(candidate.branch) ?? []) {
        const key = prKey(candidate.repo, pr.number);
        const fresh =
          pr.observation.state === 'open' ||
          (pr.observation.state === 'merged' &&
            Date.parse(pr.observation.mergedAt ?? '') >= Date.parse(task.createdAt));
        // A PR only this task holds, linked under an older spec version, is its own to take up again (the branch is the kept one).
        const taking =
          holders.get(key) === 1 &&
          reassociation(task, pr.observation.url, this.ports.clock.now(), pr.observation).kind === 'move';
        if (!fresh || (claimed.has(key) && !taking)) continue;
        claimed.add(key);
        link.push({ url: pr.observation.url, because: candidate.because });
        observed.push(pr.observation);
      }
    }
    for (const created of candidates.createdUrls) {
      const parts = prUrlParts(created.url);
      const key = parts === null ? undefined : prKey(parts.repo, parts.number);
      if (key === undefined || claimed.has(key)) continue;
      claimed.add(key);
      link.push(created);
    }
    const releases = await this.releasesFor(task, observed, answers, budget);
    return { link, observed, releases };
  }

  /** The release each merged, unreleased PR of the task first shipped in, as far as this tick can tell. */
  private async releasesFor(
    task: Task,
    observed: readonly PrObservation[],
    answers: ReadonlyMap<string, RepositoryAnswer>,
    budget: { compares: number },
  ): Promise<readonly { readonly url: string; readonly releasedIn: ReleasedIn }[]> {
    const found: { url: string; releasedIn: ReleasedIn }[] = [];
    for (const pr of prHistory(task)) {
      if (pr.releasedIn !== null) continue;
      const seen = observed.find(entry => entry.url === pr.url);
      const mergedAt = seen === undefined ? pr.mergedAt : seen.mergedAt;
      const mergeSha = seen === undefined ? pr.mergeSha : seen.mergeSha;
      const releases = answers.get(repoKey(pr.repo))?.releases;
      if (mergedAt === null || mergeSha === null || releases === null || releases === undefined) continue;
      const known = this.notIn.get(`${repoKey(pr.repo)}#${mergeSha}`) ?? new Set<string>();
      this.notIn.set(`${repoKey(pr.repo)}#${mergeSha}`, known);
      const candidates = (releaseCandidates(releases, mergedAt) ?? []).filter(release => !known.has(release.tag));
      for (const release of candidates.slice(0, MAX_COMPARES_PER_PR)) {
        if (budget.compares <= 0) return found;
        budget.compares -= 1;
        const outcome = await this.ports.gh.run(compareArguments(pr.repo, mergeSha, release.tag));
        const contains = outcome.kind === 'ok' ? tagContains(outcome.stdout) : null;
        if (contains === null) break;
        if (contains) {
          found.push({ url: pr.url, releasedIn: releasedIn(release) });
          break;
        }
        known.add(release.tag);
      }
    }
    return found;
  }

  /**
   * Whether an update would change the task, decided by the same rules the write applies, on the task as
   * this tick read it. It keeps a poll that learned nothing from costing a task write.
   */
  private wouldChange(task: Task, update: PrUpdate, index: BoardIndex): boolean {
    const dry = applyPrUpdate(task, update, {
      now: this.ports.clock.now(),
      actor: { kind: 'daemon' },
      standing: 'daemon',
      index,
    });
    // A stable cache can still hold a done that was kept: a task that owes one and has no open pull request left goes to the write.
    return dry.task !== null || isDoneDue(task);
  }

  /**
   * One tick's writes, inside the board's dependency section (nothing else queue-dependent runs between them, and nothing here waits on
   * anything outside the board: what is true is said after). ORDER keeps the speed from costing a rule. Every changed task is written
   * CACHE-ONLY (what GitHub said; no task ends: that reads the STORED clash waits). The queue is settled once,
   * and only when a write changed what it judges (or a settle is owed): a tick that moved nothing there reads the board no more. Only
   * after a settle that SUCCEEDED are the tasks that owe a kept done asked, on the live row each cache write answered, and one that moves
   * the queue settles it before the next one is asked. A settle that failed ends no task this tick and is owed.
   */
  private async batched(batch: PrBatch, changes: readonly Change[], wrote: Set<string>): Promise<readonly Task[]> {
    const sent: Task[] = [];
    const owing: { readonly live: Task; readonly update: PrUpdate }[] = [];
    let queueChanged = this.owed;
    for (const { task, update } of changes) {
      if (this.stopped) break;
      const outcome = await this.write(task, seen => batch.recordPullRequests(task.id, update, seen, true));
      if (outcome === undefined) continue;
      if (outcome.task !== null) {
        sent.push(outcome.task);
        wrote.add(task.id);
      }
      queueChanged ||= outcome.queueMoved === true;
      owing.push({ live: outcome.task ?? task, update });
    }
    this.owed = queueChanged;
    if (queueChanged && (this.stopped || !(await this.settle(batch)))) return sent;
    for (const { live, update } of owing) {
      if (this.stopped) break;
      if (!isDoneDue(live)) continue;
      // `unnamed`: a cache write changes no history, so it keeps the revision, and the same edge name would be answered from the cache
      // write's stored answer; the end is state-based (a done kept, no open pull request, no wait) and idempotent.
      const outcome = await this.write(live, () => batch.recordPullRequests(live.id, update, undefined, false));
      if (outcome === undefined) continue;
      if (outcome.task !== null) {
        sent.push(outcome.task);
        wrote.add(live.id);
      }
      this.owed = outcome.queueMoved === true;
      if (this.owed && !(await this.settle(batch))) break;
    }
    return sent;
  }

  /** The one settle of the clash queue a tick's writes left to it; a failure is reported once and is owed: the next tick settles again, writes or none. */
  private async settle(batch: PrBatch): Promise<boolean> {
    try {
      await batch.settle();
      this.owed = false;
      this.warned.delete('settle');
      return true;
    } catch (error) {
      this.owed = true;
      this.warnOnce('settle', `GitHub watcher: could not settle the clash queue: ${detail(error)}`);
      return false;
    }
  }

  /** Writes one task's update through `send` (given the revision that names it, or none); `undefined` when it failed (said once). */
  private async write(
    task: Task,
    send: (seen: number | undefined) => Promise<PrUpdateOutcome>,
  ): Promise<PrUpdateOutcome | undefined> {
    try {
      const outcome = await send(taskRevision(task));
      this.warned.delete(`card:${task.id}`);
      return outcome;
    } catch (error) {
      this.warnOnce(`card:${task.id}`, `GitHub watcher: could not update ${formatTaskRef(task)}: ${detail(error)}`);
      return undefined;
    }
  }

  private warnOnce(key: string, message: string): void {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    this.ports.diagnostics.warn(message);
  }
}
