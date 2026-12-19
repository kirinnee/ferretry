import { basename, dirname, join } from 'node:path';
import type { Instant } from '@ferretry/std';
import {
  MAX_DISMISSED_SUGGESTIONS,
  MAX_FOLDED_PATHS,
  MAX_FOLDED_PER_DISMISSAL,
  MAX_SEEN_FOLDERS,
  MAX_SUGGESTIONS,
  type ProjectInfo,
  type ProjectSuggestion,
  type SuggestionsAnswer,
  type SuggestionsFile,
  type SuggestionStopReason,
  SUGGESTION_TIERS,
} from '../../../contract/index.ts';
import { isAtOrUnder, isHomeOrAbove } from '../folders/fence.ts';
import { type SuggestBound, UNBOUNDED } from './bound.ts';
import { remoteLabel } from './remote-label.ts';
import type { SuggestScanResult } from './scan.ts';
import {
  heldRepositories,
  registeredCommons,
  suggestible,
  suggestibleByName,
  type SuggestibleContext,
  type SuggestibleMachine,
} from './suggestible.ts';

const EMPTY: SuggestionsFile = { format: 1, dismissed: [], groups: [], seen: [] };

/** How many remembered folders are looked at together when the gone ones are dropped. */
const CLEANUP_BATCH = 16;
/** The most folders one answer judges (the newest first), how many are judged together, and how long a judgement is kept. */
const MAX_JUDGED_FOLDERS = 300;
const JUDGE_BATCH = 16;
const JUDGEMENT_KEPT_MS = 15_000;

/** A folder ferrets ran in, as the ferret list says. */
export interface FerretFolder {
  readonly folder: string;
  readonly lastActivity: Instant;
}

/** A folder that may be offered, as the one predicate and the repository questions judged it. */
interface Offered {
  readonly root: string;
  readonly kind: 'repo' | 'recent';
  readonly tier: 'remote' | 'git' | 'plain';
  readonly remote?: string;
}

const tierRank = (tier: string): number => SUGGESTION_TIERS.indexOf(tier as (typeof SUGGESTION_TIERS)[number]);

/** The suggestions file, read and updated on one serialization chain. */
export interface SuggestionsStore {
  read(): Promise<SuggestionsFile>;
  update(change: (current: SuggestionsFile) => SuggestionsFile): Promise<void>;
}

/**
 * Which step a clock is asked for: the scan itself, the housekeeping after it, or the privacy pass an answer waits on (each has
 * its own, much shorter, time for the last one: a reply to a person never waits on a slow disk).
 */
type SuggestionsWork = 'scan' | 'cleanup' | 'answer';

export interface SuggestionsDeps {
  readonly store: SuggestionsStore;
  /** The folder and git questions the one predicate asks (the folders port's own). */
  readonly machine: SuggestibleMachine & { readonly gitRemote: (root: string) => Promise<string | undefined> };
  /** The daemon's temp folders, so a folder inside one is never offered. */
  readonly tempRoots: () => Promise<readonly string[]>;
  /** The folders ferrets ran in, newest first; empty when the ferret list is not there. */
  readonly ferretFolders: () => Promise<readonly FerretFolder[]>;
  readonly projects: () => Promise<readonly ProjectInfo[]>;
  /** The scan itself: given the registered projects and the clock of this run, answers what it found. */
  readonly scan: (projects: readonly ProjectInfo[], bound: SuggestBound) => Promise<SuggestScanResult>;
  /** The clock of one step of one run: over when its time is up or the job was told to stop. */
  readonly bound: (signal: AbortSignal, work: SuggestionsWork) => SuggestBound;
  /** Whether a folder is still there (a remembered ferret folder that was deleted is forgotten). */
  readonly isDirectory: (path: string) => Promise<boolean>;
  /**
   * Which of the folders may be SAID: the folder's real path passes the folder explorer's whole privacy policy (not private,
   * no sign-in file in it or above it, not in a tree no project is read from), and, for a place outside the home, `outsideHome`
   * (when given) did not refuse. Called with no gate, only the privacy rules apply. A path that does not resolve is not said.
   * It judges the paths in the order given, within `bound` and a cap, and answers only what it PROVED visible.
   */
  readonly visible: (
    paths: readonly string[],
    outsideHome: (() => Promise<void>) | undefined,
    bound: SuggestBound,
  ) => Promise<ReadonlySet<string>>;
  readonly home: () => Promise<string>;
  readonly now: () => Instant;
  /** Asks the kernel to run the scan job now (coalesced with a running one). */
  readonly requestRun: () => void;
}

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1) || path;

/**
 * What Projects suggests, held in one place: the last scan's result in memory (a scan runs at boot and when asked, as a kernel
 * job), the folders ferrets were started in and the ones put off ("Not now") in `state/projects/suggestions.json`.
 *
 * Nothing here registers anything. What a person sees is worked out when asked: the scan's result, with what has since become
 * a project taken out, what was put off (and everything inside it) taken out, and a folder a ferret was started in (that no
 * scan result covers) added. EVERY path in an answer that did not come from the scan (a remembered ferret folder, a put-off
 * folder) is judged by the folder privacy policy first, and one outside the home needs the caller's `outsideHome` gate.
 */
export class ProjectSuggestions {
  private found: SuggestScanResult | undefined;
  /** What each folder judged to be, kept a few seconds: an answer asks git about every ferret folder, and the page asks often. */
  private readonly judged = new Map<string, { readonly at: number; readonly offered: Offered | undefined }>();
  private scannedAt: Instant | undefined;
  private scanning = false;

  constructor(private readonly deps: SuggestionsDeps) {}

  /**
   * The kernel job's body: one scan, never throwing (a failed scan keeps the last good result). `signal` is the job's: the
   * walk, its privacy looks and the clean-up after it stop at it.
   */
  async runScan(signal: AbortSignal = new AbortController().signal): Promise<void> {
    this.scanning = true;
    try {
      const projects = await this.deps.projects();
      this.found = await this.deps.scan(projects, this.deps.bound(signal, 'scan'));
      this.scannedAt = this.deps.now();
      await this.forgetGoneFolders(this.deps.bound(signal, 'cleanup'));
    } finally {
      this.scanning = false;
    }
  }

  /** `POST .../scan`: starts a scan (or joins the one running) and answers at once. */
  async requestScan(outsideHome?: () => Promise<void>): Promise<SuggestionsAnswer> {
    this.scanning = true;
    this.deps.requestRun();
    return await this.answer(outsideHome);
  }

  /**
   * A ferret was started in the repository at `root`: remember it so it is offered (and marked "ferrets ran here"). Registers
   * nothing. A folder the privacy policy does not accept is not remembered at all.
   */
  async markSeen(root: string): Promise<void> {
    // The home folder (or one above it) is never remembered as a place to offer, whenever a ferret was started in it.
    const [home, tempRoots] = await Promise.all([this.deps.home(), this.deps.tempRoots()]);
    if (!suggestibleByName(root, { home, tempRoots })) return;
    const bound = this.deps.bound(new AbortController().signal, 'answer');
    if (!(await this.deps.visible([root], undefined, bound)).has(root)) return;
    await this.deps.store.update(file =>
      file.seen.includes(root) ? file : { ...file, seen: [...file.seen, root].slice(-MAX_SEEN_FOLDERS) },
    );
  }

  /**
   * "Not now": exactly this folder is no longer offered. When it is a suggestion the scan made, the checkouts it folded (a group's
   * repositories, a repository's worktrees) are remembered with it and hidden too, and only those: a folder that merely sits
   * above or beside other suggestions hides none of them.
   */
  async dismiss(path: string, outsideHome?: () => Promise<void>): Promise<SuggestionsAnswer> {
    const folded = (this.found?.suggestions.find(suggestion => suggestion.path === path)?.checkouts ?? []).slice(
      0,
      MAX_FOLDED_PER_DISMISSAL,
    );
    await this.deps.store.update(file => {
      if (file.dismissed.includes(path) && (folded.length === 0 || file.groups.some(group => group.path === path)))
        return file;
      const dismissed = (file.dismissed.includes(path) ? file.dismissed : [...file.dismissed, path]).slice(
        -MAX_DISMISSED_SUGGESTIONS,
      );
      // A dismissal that is forgotten takes its folded checkouts with it; the whole is bounded, the oldest group going first.
      const groups = [
        ...file.groups.filter(group => group.path !== path),
        ...(folded.length === 0 ? [] : [{ path, checkouts: folded }]),
      ].filter(group => dismissed.includes(group.path));
      let total = groups.reduce((sum, group) => sum + group.checkouts.length, 0);
      while (total > MAX_FOLDED_PATHS && groups.length > 0) total -= groups.shift()?.checkouts.length ?? 0;
      return { ...file, dismissed, groups };
    });
    return await this.answer(outsideHome);
  }

  async answer(outsideHome?: () => Promise<void>): Promise<SuggestionsAnswer> {
    const [file, projects, home, tempRoots] = await Promise.all([
      this.deps.store.read(),
      this.deps.projects(),
      this.deps.home(),
      this.deps.tempRoots(),
    ]);
    const context: SuggestibleContext = { home, tempRoots, commons: registeredCommons(projects) };
    // Newest first, ferret folders before put-off ones: what the list needs most is judged first, and a slow disk can only
    // cut the tail. The pass has its own short deadline and cap, so this answer never waits on a stuck look.
    const bound = this.deps.bound(new AbortController().signal, 'answer');
    const owned = projects.filter(project => !isHomeOrAbove(project.path, home)).map(project => project.path);
    const isProject = (path: string): boolean => owned.some(project => isAtOrUnder(path, project));
    // The other repositories a project holds (extra and inside ones): a scan row's folder is theirs, or holds one, or is a repository
    // whose git directory a project already has.
    const held = heldRepositories(projects)
      .map(repository => repository.path)
      .filter(path => !isHomeOrAbove(path, home));
    // The folders ferrets ran in (the ferret list, and the ones remembered from a start) go through the ONE predicate, and
    // are named by the repository they belong to: a folder that fails it is simply not shown, whenever it was stored.
    const activity = new Map<string, Instant | undefined>();
    for (const { folder, lastActivity } of await this.deps.ferretFolders().catch(() => [])) {
      if (!activity.has(folder)) activity.set(folder, lastActivity);
    }
    for (const folder of [...file.seen].reverse()) if (!activity.has(folder)) activity.set(folder, undefined);
    const candidates = [...activity.keys()].filter(path => !isProject(path)).slice(0, MAX_JUDGED_FOLDERS);
    const offered = await this.judgeAll(candidates, context, bound);
    const rootActivity = new Map<string, Instant | undefined>();
    const rootOffer = new Map<string, Offered>();
    for (const [folder, offer] of offered) {
      rootOffer.set(offer.root, offer);
      const at = activity.get(folder);
      const known = rootActivity.get(offer.root);
      rootActivity.set(
        offer.root,
        known === undefined || (at !== undefined && Date.parse(at) > Date.parse(known)) ? at : known,
      );
    }
    // Remembered paths are said only when the folder policy (and the outside-home gate) lets them be. What is hidden here
    // still hides suggestions below: filtering needs no disclosure.
    const remembered = [...new Set([...rootOffer.keys(), ...[...file.dismissed].reverse()])];
    const visible = await this.deps.visible(remembered, outsideHome, bound);
    const judgedInTime = !bound.expired();
    // Put off is EXACT: the folder said no to, and the checkouts a dismissed suggestion folded (and what is inside those). A plain
    // folder put off hides nothing else, so a repository found below it is still offered.
    const dismissedPaths = new Set(file.dismissed);
    const foldedPaths = file.groups.flatMap(group => group.checkouts);
    const putOff = (path: string): boolean =>
      dismissedPaths.has(path) || foldedPaths.some(checkout => isAtOrUnder(path, checkout));
    // A suggestion is gone once it is a project, or holds one (a rescan hands its other repositories out one by one).
    const open = (suggestion: { readonly path: string }): boolean =>
      !isProject(suggestion.path) &&
      !owned.some(project => isAtOrUnder(project, suggestion.path)) &&
      !held.some(repository => isAtOrUnder(suggestion.path, repository) || isAtOrUnder(repository, suggestion.path)) &&
      !context.commons.has(join(suggestion.path, '.git')) &&
      !putOff(suggestion.path);
    // What a scan found is a listing of the disk as it was; the same name rules apply to it as to everything else.
    const scanned = (this.found?.suggestions ?? []).filter(
      suggestion => open(suggestion) && suggestibleByName(suggestion.path, context),
    );
    const ran = (path: string): Instant | undefined | null => {
      let latest: Instant | undefined;
      let any = false;
      for (const [root, at] of rootActivity) {
        if (!visible.has(root) || !isAtOrUnder(root, path)) continue;
        any = true;
        if (at !== undefined && (latest === undefined || Date.parse(at) > Date.parse(latest))) latest = at;
      }
      return any ? latest : null;
    };
    const marked: ProjectSuggestion[] = scanned.map(({ checkouts: _folded, ...suggestion }) => {
      const at = ran(suggestion.path);
      return {
        ...suggestion,
        ferretsRan: at !== null,
        ...(at === null || at === undefined ? {} : { lastActivity: at }),
      };
    });
    // A folder a ferret was started in that the scan did not reach (deeper, outside the home, scan not run yet) is offered as it is.
    const extra: ProjectSuggestion[] = [...rootOffer.values()]
      .filter(offer => visible.has(offer.root) && open({ path: offer.root }))
      .filter(offer => !marked.some(suggestion => isAtOrUnder(offer.root, suggestion.path)))
      .map(offer => {
        const at = rootActivity.get(offer.root);
        return {
          path: offer.root,
          name: nameOf(offer.root),
          kind: offer.kind,
          tier: offer.tier,
          ...(offer.remote === undefined ? {} : { remote: offer.remote }),
          repoCount: offer.kind === 'repo' ? 1 : 0,
          repoNames: offer.kind === 'repo' ? [nameOf(offer.root)] : [],
          ferretsRan: true,
          ...(at === undefined ? {} : { lastActivity: at }),
        };
      });
    // Git repositories with a remote first, then without one, then plain folders; inside a tier, ferret use then newest use.
    const ranked = [...marked, ...extra].sort(
      (a, b) =>
        tierRank(a.tier) - tierRank(b.tier) ||
        Number(b.ferretsRan) - Number(a.ferretsRan) ||
        (Date.parse(b.lastActivity ?? '') || 0) - (Date.parse(a.lastActivity ?? '') || 0) ||
        (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
    );
    // The answer's limit is applied AFTER what was put off is taken out, so "Not now" always lets the next candidate in.
    const suggestions = ranked.slice(0, MAX_SUGGESTIONS);
    // The privacy pass that ran out of time is said like a scan that did: some remembered folders may be missing.
    const stoppedBy: SuggestionStopReason | undefined =
      ranked.length > MAX_SUGGESTIONS ? 'suggestions' : (this.found?.stoppedBy ?? (judgedInTime ? undefined : 'time'));
    const sayable = file.dismissed.filter(path => visible.has(path));
    return {
      suggestions,
      dismissed: sayable,
      // Only what a SAID dismissal folded is said with it.
      folded: file.groups
        .filter(group => visible.has(group.path))
        .flatMap(group => group.checkouts)
        .slice(0, MAX_FOLDED_PATHS),
      scanning: this.scanning,
      ...(this.scannedAt === undefined ? {} : { scannedAt: this.scannedAt }),
      ...(stoppedBy === undefined ? {} : { stoppedBy }),
    };
  }

  /**
   * Judges folders a few at a time inside `bound`: the ones that pass the one predicate, each named by the repository it
   * belongs to (a subfolder or a linked checkout is its repository's main folder). A folder not judged in time is not offered.
   */
  private async judgeAll(
    folders: readonly string[],
    context: SuggestibleContext,
    bound: SuggestBound,
  ): Promise<ReadonlyMap<string, Offered>> {
    const offered = new Map<string, Offered>();
    for (let at = 0; at < folders.length && !bound.expired(); at += JUDGE_BATCH) {
      const batch = folders.slice(at, at + JUDGE_BATCH);
      const done = await bound.within(
        Promise.all(batch.map(async folder => [folder, await this.judge(folder, context)] as const)),
      );
      if (done === undefined) break;
      for (const [folder, offer] of done) if (offer !== undefined) offered.set(folder, offer);
    }
    return offered;
  }

  private async judge(folder: string, context: SuggestibleContext): Promise<Offered | undefined> {
    const now = Date.parse(this.deps.now());
    const kept = this.judged.get(folder);
    if (kept !== undefined && now - kept.at < JUDGEMENT_KEPT_MS) return kept.offered;
    const offered = await this.judgeNow(folder, context).catch(() => undefined);
    if (this.judged.size > MAX_JUDGED_FOLDERS * 2) this.judged.clear();
    this.judged.set(folder, { at: now, offered });
    return offered;
  }

  private async judgeNow(folder: string, context: SuggestibleContext): Promise<Offered | undefined> {
    const passed = await suggestible(folder, context, this.deps.machine, { worktrees: true });
    if (passed === undefined) return undefined;
    // Not in a repository: the folder itself, a plain folder.
    if (passed.common === undefined) return { root: folder, kind: 'recent', tier: 'plain' };
    // A bare repository or a submodule's is not guessed at; a work tree is named by the repository's main folder.
    if (basename(passed.common) !== '.git') return undefined;
    const root = dirname(passed.common);
    if (root !== folder && !(await suggestible(root, context, this.deps.machine, { worktrees: true })))
      return undefined;
    const remote = remoteLabel(await this.deps.machine.gitRemote(root));
    return {
      root,
      kind: 'repo',
      tier: remote === undefined ? 'git' : 'remote',
      ...(remote === undefined ? {} : { remote }),
    };
  }

  /**
   * A remembered ferret folder that is no longer a folder is dropped, so the list never offers one that cannot be registered.
   * Only the folders ACTUALLY looked at and found gone are removed, inside the serialized update, so a folder remembered while
   * this runs is never lost. The looks are a few at a time, none starts once `bound` is spent, and one stuck call is given up on
   * (its folder stays: not proved gone).
   */
  private async forgetGoneFolders(bound: SuggestBound = UNBOUNDED): Promise<void> {
    const { seen } = await this.deps.store.read();
    const [home, tempRoots] = await Promise.all([this.deps.home(), this.deps.tempRoots()]);
    // A folder kept from before the rule (a temp folder, a scratchpad) is dropped for good; it was not shown anyway.
    const gone = new Set(seen.filter(path => !suggestibleByName(path, { home, tempRoots })));
    for (let at = 0; at < seen.length && !bound.expired(); at += CLEANUP_BATCH) {
      const batch = seen.slice(at, at + CLEANUP_BATCH);
      const looked = await bound.within(
        Promise.all(batch.map(async path => ({ path, there: await this.deps.isDirectory(path).catch(() => true) }))),
      );
      if (looked === undefined) break;
      for (const { path, there } of looked) if (!there) gone.add(path);
    }
    if (gone.size === 0) return;
    await this.deps.store.update(current => ({ ...current, seen: current.seen.filter(path => !gone.has(path)) }));
  }
}

export { EMPTY as EMPTY_SUGGESTIONS_FILE };
