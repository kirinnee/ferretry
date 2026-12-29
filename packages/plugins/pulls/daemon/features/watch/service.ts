import type { Log } from '@ferretry/kernel/contract';
import type { Result } from '@ferretry/std';
import type { GitAccount, GitAccountId } from '@ferretry/plugin-git-accounts/contract';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import {
  PULLS_CODES,
  settingsOf,
  WATCH_EVENTS,
  type PokeAnswer,
  type PokeRequest,
  type PullsConfig,
  type WatchedPull,
  type WatchedRepo,
  type WatchedUnread,
  type WatchOverview,
  type WatchProjectView,
  type WatchSnapshot,
} from '../../../contract/index.ts';
import type { GithubClient, ReadFailure } from '../../adapters/github/client.ts';
import { intervalFor, isViewed } from './cadence.ts';
import { eventsOf, type WatchEventLine } from './events.ts';
import { observeRepo, type Observation } from './observe.ts';
import { SLOW_EVERY_MS } from './main-read.ts';
import { Pacer } from './pacing.ts';
import { PokeBook } from './pokes.ts';
import { hasReader, reposOf, type WatchedRepoRef } from './repos.ts';
import type { WatchStore } from './store.ts';
import { fitSnapshot, tellablePulls } from './fit.ts';
import { buzzOf, summaryBuzzOf, type PullBuzz } from './words.ts';

export interface WatchDeps {
  readonly github: Pick<GithubClient, 'get' | 'getAll'> & {
    readonly budget: Pick<GithubClient['budget'], 'pausedUntil'>;
  };
  readonly store: WatchStore;
  readonly projects: () => Promise<readonly ProjectInfo[]>;
  readonly accounts: () => Promise<readonly GitAccount[]>;
  readonly config: () => PullsConfig | undefined;
  /** Hands one push to Access. `undefined` while Access is not there: events are then recorded but not sent. */
  readonly buzz: () => ((buzz: PullBuzz) => Promise<unknown>) | undefined;
  /** Tells open screens a project's PRs or CI changed; with `detail`, which repository and which PRs moved. */
  readonly changed: (project: string, detail?: ChangedDetail) => void;
  readonly nowMs: () => number;
  /** In [0, 1): the jitter of a backoff, so projects that failed together do not all come back together. */
  readonly random: () => number;
  readonly log: Log;
}

/** Which repository (as `owner/name`) of a project moved, and the PRs that did. */
interface ChangedDetail {
  readonly repo: string;
  readonly numbers: number[];
}

/**
 * At most this many repositories are looked at in one pass; the rest are due next tick, so a long list is paced, not a burst.
 * The pass runs every few seconds, so a project with several hot repositories is not starved by this cap.
 */
const MAX_LOOKS_PER_PASS = 8;
/** After a 5xx from GitHub an account is left alone for 30 s, doubling per failure in a row up to 15 min, jittered down to half. */
const BACKOFF_BASE_MS = 30_000;
const BACKOFF_MAX_MS = 900_000;
/** More than this many alerts of one kind in one repository, in one pass, become ONE alert that counts them. */
const SUMMARY_ABOVE = 3;

interface Hold {
  readonly code: string;
  readonly untilMs: number;
}

/**
 * Repositories this project's watch could read (an account is there) and has not read yet: the first read of a big project takes a
 * while. A repository whose FIRST look failed (renamed, deleted, no access) is counted apart as `unreadable`: it is not "still to come".
 */
const unread = (
  watching: boolean,
  refs: readonly WatchedRepoRef[],
  snapshot: WatchSnapshot | undefined,
  failedFirst: ReadonlyMap<string, string>,
): { readonly waiting: number; readonly unreadable: readonly WatchedUnread[] } => {
  if (!watching) return { waiting: 0, unreadable: [] };
  const open = refs.filter(
    ref =>
      ref.account !== undefined &&
      !(snapshot?.repos ?? []).some(each => each.account === ref.account?.id && sameRepo(each.repo, ref.repo)),
  );
  const unreadable: WatchedUnread[] = [];
  for (const ref of open) {
    const code = ref.account === undefined ? undefined : failedFirst.get(lookKey(ref.account.id, ref.repo));
    if (code !== undefined) unreadable.push({ repo: ref.repo, code: code.slice(0, 60) });
  }
  return { waiting: open.length - unreadable.length, unreadable };
};

/** A repository without the times of its looks: a look that found nothing new is not a move (and writes nothing, tells nobody). */
const steady = ({ checkedAt: _at, runsAt: _runs, main, release, ...rest }: WatchedRepo) => ({
  ...rest,
  ...(main === undefined ? {} : { main: { ...main, lookedAt: undefined, checksAt: undefined } }),
  ...(release === undefined ? {} : { release: { ...release, lookedAt: undefined } }),
});
const samePulls = (a: readonly WatchedRepo[], b: readonly WatchedRepo[]): boolean =>
  JSON.stringify(a.map(steady)) === JSON.stringify(b.map(steady));

/**
 * One repository AS ONE ACCOUNT reads it: what a look, a due time and a poke are each kept under. Two projects that link the
 * same repository to the same account share it, so GitHub is asked once for both and a poke counts once.
 */
const lookKey = (account: string, repo: { readonly owner: string; readonly name: string }): string =>
  `${account}|${repo.owner}/${repo.name}`.toLowerCase();

type Reader = Pick<GithubClient, 'get' | 'getAll'>;

/** The reader the watch's looks use: every REAL charged request (not a `304`) is counted against the account's background pace. */
function metered(github: Reader, account: string, pacer: Pacer): Reader {
  return {
    getAll: github.getAll.bind(github),
    get: async reading => {
      const out = await github.get(reading);
      if (out.ok ? !out.value.fromCache : out.error.status !== undefined && out.error.status !== 304)
        pacer.charge(account);
      return out;
    },
  };
}

/** One look's answer, shared by every project that links the same account and repository in a pass. */
type Shared = Map<string, Promise<Result<Observation, ReadFailure>>>;

/** At most this many of a pass's looks may be edge looks, so the level timer always has its share. */
const POKED_PER_PASS = MAX_LOOKS_PER_PASS / 2;
/** The most places of a pass the project a screen shows may take while another project is also due. */
const SHOWN_PER_PASS = 5;

const sameRepo = (
  a: { readonly owner: string; readonly name: string },
  b: { readonly owner: string; readonly name: string },
): boolean => a.owner.toLowerCase() === b.owner.toLowerCase() && a.name.toLowerCase() === b.name.toLowerCase();

const withoutTime = steady;

/** The PR numbers whose summary differs between two looks (one side missing counts), in ascending order. */
function changedNumbers(before: readonly WatchedPull[], after: readonly WatchedPull[]): number[] {
  const was = new Map(before.map(pull => [pull.number, JSON.stringify(pull)] as const));
  const now = new Map(after.map(pull => [pull.number, JSON.stringify(pull)] as const));
  const numbers = new Set<number>();
  for (const [number, json] of now) if (was.get(number) !== json) numbers.add(number);
  for (const number of was.keys()) if (!now.has(number)) numbers.add(number);
  return [...numbers].sort((a, b) => a - b).slice(0, 100);
}

const accountIdsOf = (refs: readonly WatchedRepoRef[]): string[] =>
  refs.flatMap(ref => (ref.account === undefined ? [] : [ref.account.id]));

/** The repositories a project reads and the account each is read as: two looks agree when this text does. */
const linksOf = (refs: readonly WatchedRepoRef[]): string =>
  refs.map(ref => `${ref.repo.owner}/${ref.repo.name}@${ref.account?.id ?? ''}`).join(',');

/** Each (event, repository) group over {@link SUMMARY_ABOVE} becomes one alert that counts them; the rest go as they are. */
function coalesce(project: string, lines: readonly WatchEventLine[]): readonly PullBuzz[] {
  const groups = new Map<string, WatchEventLine[]>();
  for (const line of lines) {
    const key = `${line.event}|${line.pull.repo.owner}/${line.pull.repo.name}`;
    groups.set(key, [...(groups.get(key) ?? []), line]);
  }
  return [...groups.values()].flatMap(group =>
    group.length > SUMMARY_ABOVE ? [summaryBuzzOf(project, group)] : group.map(line => buzzOf(project, line)),
  );
}

/** A repository that is due: whose project, under which key, when last looked at, and whether the edge asked for it. */
interface DueLook {
  readonly projects: ProjectInfo[];
  readonly key: string;
  readonly last: number;
  readonly poked: boolean;
}

/**
 * The watch: for each project with watch ON, look at its GitHub repositories on a cadence, keep what was seen, tell open
 * screens when it changed and the phone when something worth a buzz happened.
 *
 * - The cadence is PER REPOSITORY (the level check): 20 s where a PR is open or CI is running, else 60 s with a screen
 *   open, else 5 min. The edge ({@link WatchService.poke}) brings a repository's look forward on top of that.
 * - Nothing is asked of GitHub for a project with watch off (or for a project with no GitHub repository).
 * - One look at a time (a slow GitHub never piles ticks up).
 * - A repository whose read failed keeps what it last showed and tells nobody anything.
 * - The first look at a repository is a silent baseline.
 * - An account is one budget for every project: GitHub's `Retry-After`, a secondary limit, a 429 and a run of 5xx each make
 *   it wait (backoff capped and jittered), and until then no project reading as it asks anything.
 * - A look that lands after its project, its link or its account is gone writes nothing and sends nothing, and the link is
 *   read again right before each GitHub read, so a link removed mid-pass means no read at all.
 */
export class WatchService {
  /** When each repository of each project was last asked about (by {@link lookKey}). */
  readonly #lastLook = new Map<string, number>();
  /** Repositories (by {@link lookKey}) whose first look failed and that nothing was ever kept of: told apart from "not read yet". */
  readonly #failedFirst = new Map<string, string>();
  /** When each repository's default branch name and newest release were last asked: they are asked at most every five minutes. */
  readonly #slowAsked = new Map<string, number>();
  /** The looks the edge asked for ({@link WatchService.poke}). */
  readonly #pokes = new PokeBook();
  /** What the background watch has spent per account this hour. */
  readonly #pacer: Pacer;
  readonly #seen = new Map<string, WatchSnapshot>();
  /** Bumped when a project (by id) or an account (by id) goes: a look that began before the bump is stale. */
  readonly #generation = new Map<string, number>();
  readonly #backoff = new Map<string, { fails: number; untilMs: number }>();
  #lastRead: number | undefined;
  #running: Promise<void> | undefined;
  /** Writes and removals of snapshots, one at a time, so a stale look can never land after a removal. */
  #chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: WatchDeps) {
    this.#pacer = new Pacer(deps.nowMs);
  }

  /** A screen asked for the status: while it keeps asking, the watch looks every minute. */
  markViewed(): void {
    this.#lastRead = this.deps.nowMs();
  }

  /** Which project a screen shows, and when it last said so: that project's repositories are looked at before the others'. */
  readonly #onScreen = new Map<string, number>();

  /** One pass over every project that is due. Total: a failure is logged, never thrown. */
  tick(): Promise<void> {
    this.#running ??= this.#pass().finally(() => {
      this.#running = undefined;
    });
    return this.#running;
  }

  async #pass(): Promise<void> {
    try {
      const config = this.deps.config();
      const now = this.deps.nowMs();
      const viewed = isViewed(this.#lastRead, now);
      const [projects, accounts] = await Promise.all([this.deps.projects(), this.deps.accounts()]);
      const watched = projects.filter(project => settingsOf(config, project.id, hasReader(project, accounts)).watch);
      if (watched.length === 0) return;
      const due = new Map<string, DueLook>();
      for (const project of watched) {
        const snapshot = await this.#snapshot(project.id);
        for (const ref of reposOf(project, accounts)) {
          // A repository with no account to read it as, or whose account is waiting (paused, backing off) or has spent its
          // share of the hour on the background, asks nothing.
          if (ref.account === undefined || this.#holdOf(ref.account.id, now) !== undefined) continue;
          if (!this.#pacer.allowsEdge(ref.account.id)) continue;
          const key = lookKey(ref.account.id, ref.repo);
          const last = this.#lastLook.get(key);
          const kept = snapshot?.repos.find(each => each.account === ref.account?.id && sameRepo(each.repo, ref.repo));
          const poked = this.#pokes.due(key, now, last);
          // Over its target an account's timer stretches (never the edge), so the background settles back to its share.
          const wait =
            intervalFor(kept?.pulls ?? [], viewed, kept?.activeRuns ?? 0) * this.#pacer.stretch(ref.account.id);
          const timed = last === undefined || now - last >= wait;
          if (!poked && !timed) continue;
          const there = due.get(key);
          if (there === undefined) due.set(key, { projects: [project], key, last: last ?? -1, poked });
          else there.projects.push(project);
        }
      }
      // A poked repository first (up to its share of the pass), then the longest-waiting, and only a few: the rest are due again.
      // The project on a screen comes first (its repositories before any other's), then the longest-waiting.
      const shown = (look: DueLook): boolean => look.projects.some(each => isViewed(this.#onScreen.get(each.id), now));
      const all = [...due.values()].sort((a, b) => Number(shown(b)) - Number(shown(a)) || a.last - b.last);
      const pokedFirst = all.filter(look => look.poked).slice(0, POKED_PER_PASS);
      const chosenKeys = new Set(pokedFirst.map(look => look.key));
      // The level timer's looks come next, then any poked ones left over: a burst of pokes never starves the timer.
      // The shown project takes at most SHOWN_PER_PASS of the places, so a big project left open never starves the others (they go by
      // the longest wait, as before); places the others do not need are given back to it.
      const ordered = [...all.filter(each => !each.poked), ...all.filter(each => each.poked)];
      let shownTaken = [...chosenKeys].filter(key => all.some(look => look.key === key && shown(look))).length;
      const passedOver: DueLook[] = [];
      for (const look of ordered) {
        if (chosenKeys.size >= MAX_LOOKS_PER_PASS) break;
        if (chosenKeys.has(look.key)) continue;
        if (shown(look) && shownTaken >= SHOWN_PER_PASS) {
          passedOver.push(look);
          continue;
        }
        if (shown(look)) shownTaken += 1;
        chosenKeys.add(look.key);
      }
      for (const look of passedOver) {
        if (chosenKeys.size >= MAX_LOOKS_PER_PASS) break;
        chosenKeys.add(look.key);
      }
      const chosen = new Map<string, { project: ProjectInfo; keys: Set<string> }>();
      for (const look of all) {
        if (!chosenKeys.has(look.key)) continue;
        for (const project of look.projects) {
          const group = chosen.get(project.id) ?? { project, keys: new Set<string>() };
          group.keys.add(look.key);
          chosen.set(project.id, group);
        }
      }
      const shared: Shared = new Map();
      for (const { project, keys } of chosen.values()) await this.#look(project, accounts, config, keys, shared);
    } catch (error) {
      this.deps.log.warn('a PR watch pass failed', { reason: error instanceof Error ? error.name : 'error' });
    }
  }

  /**
   * The edge: Ferretry just acted on a repository (a push, a PR opened or merged, a comment), so a look at it is wanted now
   * and again shortly after. It brings a look FORWARD and nothing more: a project with its watch off, or a repository no
   * project reads, schedules nothing and GitHub is not asked. Total: it never throws and never waits for the look.
   */
  async poke(request: PokeRequest, scope?: readonly string[]): Promise<PokeAnswer> {
    try {
      const config = this.deps.config();
      const [projects, accounts] = await Promise.all([this.deps.projects(), this.deps.accounts()]);
      const now = this.deps.nowMs();
      const outcomes = new Map<string, 'scheduled' | 'coalesced'>();
      for (const project of projects) {
        if (request.project !== undefined && project.id !== request.project) continue;
        // A ferret's poke reaches only its own project's repositories: `scope` is those projects, absent for the daemon itself.
        if (scope !== undefined && !scope.includes(project.id)) continue;
        if (!settingsOf(config, project.id, hasReader(project, accounts)).watch) continue;
        for (const ref of reposOf(project, accounts)) {
          if (ref.account === undefined || !sameRepo(ref.repo, { owner: request.owner, name: request.repo })) continue;
          const key = lookKey(ref.account.id, ref.repo);
          // Two projects that link the same account and repository are ONE wish.
          if (!outcomes.has(key)) outcomes.set(key, this.#pokes.poke(key, now, request.branch));
        }
      }
      if (outcomes.size === 0) return { outcome: 'unwatched' };
      // Not awaited: the look is the pass's work, and a pass already running picks the wish up on the next one.
      void this.tick();
      return { outcome: [...outcomes.values()].includes('scheduled') ? 'scheduled' : 'coalesced' };
    } catch (error) {
      this.deps.log.warn('a PR poke failed', { reason: error instanceof Error ? error.name : 'error' });
      return { outcome: 'unwatched' };
    }
  }

  async #snapshot(project: string): Promise<WatchSnapshot | undefined> {
    const kept = this.#seen.get(project);
    if (kept !== undefined) return kept;
    const read = await this.deps.store.read(project);
    if (read !== undefined) this.#seen.set(project, read);
    return read;
  }

  /** Why this account is not asked right now (its budget is paused, or GitHub is failing it), or `undefined`. */
  #holdOf(account: string, now: number): Hold | undefined {
    const paused = this.deps.github.budget.pausedUntil(account as GitAccountId, 'rest');
    if (paused !== undefined) return { code: PULLS_CODES.paused, untilMs: paused };
    const backoff = this.#backoff.get(account);
    return backoff !== undefined && backoff.untilMs > now
      ? { code: PULLS_CODES.github, untilMs: backoff.untilMs }
      : undefined;
  }

  /** What a read taught about the account: an answer ends its backoff, a 5xx lengthens it, anything else changes nothing. */
  #learn(account: string, seen: Result<Observation, ReadFailure>): void {
    if (seen.ok) {
      this.#backoff.delete(account);
      return;
    }
    const status = seen.error.status;
    if (status === undefined || status < 500) return;
    const fails = (this.#backoff.get(account)?.fails ?? 0) + 1;
    const delay = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** (fails - 1));
    this.#backoff.set(account, { fails, untilMs: this.deps.nowMs() + delay * (0.5 + this.deps.random() * 0.5) });
  }

  #bump(key: string): void {
    this.#generation.set(key, (this.#generation.get(key) ?? 0) + 1);
  }

  /** Names the state of a project and the accounts it reads as; it differs once any of them has been removed. */
  #epoch(project: string, accounts: readonly string[]): string {
    return [project, ...accounts].map(key => this.#generation.get(key) ?? 0).join('.');
  }

  /** Runs `work` after every earlier one, whether or not that one failed. */
  #exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#chain.then(work);
    // Settled either way, so one failed piece of work never stops the ones queued after it.
    this.#chain = Promise.allSettled([run]);
    return run;
  }

  /** Looks at the repositories of `project` named in `only` (by {@link lookKey}); every other one keeps what it showed. */
  async #look(
    project: ProjectInfo,
    accounts: readonly GitAccount[],
    config: PullsConfig | undefined,
    only: ReadonlySet<string>,
    shared: Shared,
  ): Promise<void> {
    const before = await this.#snapshot(project.id);
    const refs = reposOf(project, accounts);
    const epoch = this.#epoch(project.id, accountIdsOf(refs));
    const repos: WatchedRepo[] = [];
    const lines: WatchEventLine[] = [];
    const moves: ChangedDetail[] = [];
    const now = new Date(this.deps.nowMs()).toISOString();
    for (const { repo, account } of refs) {
      if (account === undefined) continue;
      const earlier = before?.repos.find(each => each.account === account.id && sameRepo(each.repo, repo));
      const key = lookKey(account.id, repo);
      // Not due, or its account began waiting during this pass (a look before it failed): it is not asked, and is still due after.
      if (
        !only.has(key) ||
        this.#holdOf(account.id, this.deps.nowMs()) !== undefined ||
        !this.#pacer.allowsEdge(account.id)
      ) {
        if (earlier !== undefined) repos.push(earlier);
        continue;
      }
      // The links are read AGAIN right before each read: an earlier read in this pass can take a while, and a project that was
      // unlinked (or removed) meanwhile must not be asked about with its former account.
      if (!(await this.#stillLinked(project, refs))) return;
      const target = { project: project.id, repo, account: account.id as GitAccountId, login: account.login };
      let gone = false;
      // Every read inside the observation asks this again, so a link removed between two of its reads stops the next one.
      const linked = async (): Promise<boolean> => {
        const still = await this.#stillLinked(project, refs);
        if (!still) gone = true;
        return still;
      };
      const askedAt = this.deps.nowMs();
      // Read BEFORE the look is marked met: the burst's branches are asked for in every look of it.
      const branches = this.#pokes.branchesOf(key);
      const slowDue = askedAt - (this.#slowAsked.get(key) ?? Number.NEGATIVE_INFINITY) >= SLOW_EVERY_MS;
      if (slowDue) this.#slowAsked.set(key, askedAt);
      this.#lastLook.set(key, askedAt);
      this.#pokes.looked(key, askedAt);
      // One read for every project that links this account and repository in this pass.
      let asked = shared.get(key);
      if (asked === undefined) {
        asked = observeRepo(
          metered(this.deps.github, account.id, this.#pacer),
          target,
          earlier?.pulls ?? [],
          linked,
          branches,
          {
            held: {
              runs: earlier?.runs,
              runsAt: earlier?.runsAt,
              runsFull: earlier?.runsFull,
              runsProblem: earlier?.runsProblem,
              activeRuns: earlier?.activeRuns,
              main: earlier?.main,
              release: earlier?.release,
            },
            nowIso: new Date(askedAt).toISOString(),
            slowDue,
          },
        );
        shared.set(key, asked);
      }
      const seen = await asked;
      if (gone) return;
      this.#learn(account.id, seen);
      if (!seen.ok) {
        // Keep the last good look and say why this one did not answer (a code of ours).
        if (earlier !== undefined) repos.push({ ...earlier, problem: seen.error.code });
        else this.#failedFirst.set(key, seen.error.code);
        continue;
      }
      this.#failedFirst.delete(key);
      const entry: WatchedRepo = {
        repo,
        account: account.id,
        login: account.login,
        pulls: [...seen.value.pulls],
        ...(seen.value.activeRuns > 0 ? { activeRuns: seen.value.activeRuns } : {}),
        ...(seen.value.morePulls === true ? { morePulls: true } : {}),
        ...(seen.value.runs === undefined ? {} : { runs: [...seen.value.runs] }),
        ...(seen.value.runsAt === undefined ? {} : { runsAt: seen.value.runsAt }),
        ...(seen.value.runsProblem === undefined ? {} : { runsProblem: seen.value.runsProblem }),
        ...(seen.value.runsFull === true ? { runsFull: true } : {}),
        ...(seen.value.main === undefined ? {} : { main: seen.value.main }),
        ...(seen.value.release === undefined ? {} : { release: seen.value.release }),
        checkedAt: now,
      };
      repos.push(entry);
      if (earlier === undefined || JSON.stringify(withoutTime(earlier)) !== JSON.stringify(withoutTime(entry)))
        moves.push({ repo: `${repo.owner}/${repo.name}`, numbers: changedNumbers(earlier?.pulls ?? [], entry.pulls) });
      if (earlier !== undefined)
        lines.push(...eventsOf(earlier.pulls, tellablePulls(earlier, seen.value.pulls), seen.value.ended));
    }
    // Cut by bytes BEFORE it is compared or written: what is compared next time is exactly what was kept this time.
    const after: WatchSnapshot = fitSnapshot({ repos });
    const moved = before === undefined || !samePulls(before.repos, after.repos);
    const kept = await this.#exclusive(async () => {
      // The project, its link or its account went while GitHub was being read: nothing of this look is kept or told.
      if (this.#epoch(project.id, accountIdsOf(refs)) !== epoch || !(await this.#stillLinked(project, refs)))
        return false;
      // Written BEFORE anything is sent: a crash in between loses a buzz, never repeats one. A write that fails leaves the
      // last valid snapshot in place and tells nothing, so the next look compares against it again.
      if (moved) {
        try {
          await this.deps.store.write(project.id, after);
        } catch (error) {
          this.deps.log.warn('a watch snapshot could not be written', {
            reason: error instanceof Error ? error.name : 'error',
          });
          return false;
        }
      }
      this.#seen.set(project.id, after);
      return true;
    });
    if (!kept) return;
    if (moved) {
      // The repositories that moved are named, so a PR page re-reads only for its own PR; none named means everything may have.
      if (moves.length === 0) this.deps.changed(project.id);
      for (const move of moves) this.deps.changed(project.id, move);
    }
    await this.#tell(project.id, lines, settingsOf(config, project.id, hasReader(project, accounts)).notify);
  }

  /** Whether the project still reads these repositories as these accounts, as it is now. */
  async #stillLinked(project: ProjectInfo, refs: readonly WatchedRepoRef[]): Promise<boolean> {
    const [projects, accounts] = await Promise.all([this.deps.projects(), this.deps.accounts()]);
    const now = projects.find(each => each.id === project.id);
    return now !== undefined && linksOf(reposOf(now, accounts)) === linksOf(refs);
  }

  async #tell(
    project: string,
    lines: readonly WatchEventLine[],
    notify: Readonly<Record<string, boolean>>,
  ): Promise<void> {
    const send = this.deps.buzz();
    if (send === undefined) return;
    const wanted = lines.filter(line => WATCH_EVENTS.includes(line.event) && notify[line.event] === true);
    for (const buzz of coalesce(project, wanted)) {
      try {
        await send(buzz);
      } catch (error) {
        this.deps.log.warn('a PR push could not be sent', { reason: error instanceof Error ? error.name : 'error' });
      }
    }
  }

  /**
   * The status every screen draws. Reading it counts as having the screen open, unless the caller says `passive`: the
   * same answer (the daemon's own snapshot, never GitHub) without telling the watch a screen is looking, so a quiet
   * repository keeps its slow pace. The project page's "needs you" strip reads this way.
   */
  async overview(options: { readonly passive?: boolean; readonly project?: string } = {}): Promise<WatchOverview> {
    if (options.passive !== true) this.markViewed();
    if (options.project !== undefined) {
      this.#onScreen.delete(options.project);
      this.#onScreen.set(options.project, this.deps.nowMs());
      // A screen names one project at a time: a few remembered is plenty, and the table never grows.
      for (const old of [...this.#onScreen.keys()].slice(0, Math.max(0, this.#onScreen.size - 16)))
        this.#onScreen.delete(old);
    }
    const config = this.deps.config();
    const [projects, accounts] = await Promise.all([this.deps.projects(), this.deps.accounts()]);
    const out: WatchProjectView[] = [];
    for (const project of projects) {
      const settings = settingsOf(config, project.id, hasReader(project, accounts));
      const snapshot = await this.#snapshot(project.id);
      const refs = reposOf(project, accounts);
      const known = new Set(accounts.map(account => account.id));
      const counts = unread(settings.watch, refs, snapshot, this.#failedFirst);
      // The accounts it reads as, not only those with something kept: a first read that was refused still shows why.
      const paused = accountIdsOf(refs)
        .map(id => this.deps.github.budget.pausedUntil(id as GitAccountId, 'rest'))
        .filter((until): until is number => until !== undefined);
      out.push({
        project: project.id,
        watch: settings.watch,
        watchedBy: settings.watchedBy,
        notify: settings.notify,
        // A snapshot of an account that is gone is not shown (its next look drops it).
        repos: (snapshot?.repos ?? []).filter(repo => known.has(repo.account)),
        needsAccount: refs.filter(ref => ref.account === undefined).map(ref => ref.repo),
        ...(counts.waiting === 0 ? {} : { waiting: counts.waiting }),
        ...(counts.unreadable.length === 0 ? {} : { unreadable: counts.unreadable }),
        ...(paused.length === 0 ? {} : { pausedUntil: new Date(Math.max(...paused)).toISOString() }),
      });
    }
    return { projects: out };
  }

  /** A project is gone: its snapshot, its memory and its timer go with it. */
  async forgetProject(project: string): Promise<void> {
    this.#bump(project);
    await this.#exclusive(async () => {
      this.#seen.delete(project);
      await this.deps.store.remove(project);
    });
  }

  /** An account is gone: what it read is dropped from every project, at once. */
  async forgetAccount(account: string): Promise<void> {
    this.#bump(account);
    this.#backoff.delete(account);
    this.#pacer.forget(account);
    for (const key of [...this.#lastLook.keys()])
      if (key.startsWith(`${account.toLowerCase()}|`)) {
        this.#lastLook.delete(key);
        this.#slowAsked.delete(key);
      }
    this.#pokes.forget(`${account.toLowerCase()}|`);
    await this.#exclusive(async () => {
      for (const project of await this.deps.store.projects()) {
        const snapshot = await this.#snapshot(project);
        if (snapshot === undefined || !snapshot.repos.some(repo => repo.account === account)) continue;
        const next: WatchSnapshot = { repos: snapshot.repos.filter(repo => repo.account !== account) };
        this.#seen.set(project, next);
        await this.deps.store.write(project, next);
        this.deps.changed(project);
      }
    });
  }
}
