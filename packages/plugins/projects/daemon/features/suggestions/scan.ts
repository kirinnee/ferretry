import { basename, dirname } from 'node:path';
import {
  MAX_SUGGESTION_CANDIDATES,
  MAX_SUGGESTION_REPO_NAMES,
  type ProjectSuggestion,
  type SuggestionStopReason,
} from '../../../contract/index.ts';
import { isAtOrUnder, isHomeOrAbove } from '../folders/fence.ts';
import { folderPolicy } from '../folders/policy.ts';
import type { FolderBrowser, FolderVerdict } from '../folders/port.ts';
import { commonDirOfGitFile, CONFIG_READ_LIMIT, GITFILE_READ_LIMIT } from '../repos/scan.ts';
import { remoteLabelOfConfig } from './remote-label.ts';

/** How far below the home a repository is looked for: a repository at most this many names down (`~/a/b/c/repo` is 4). */
const MAX_SUGGEST_DEPTH = 4;
/**
 * The most folders one suggestion scan INSPECTS: every folder it opens and every child it probes (device, privacy look, `.git`)
 * is charged against this one cap, so a wide tree cannot do more work than it says. The bound that keeps a big home from holding the daemon.
 */
const MAX_SUGGEST_FOLDERS = 5000;
/** The most names read from one folder. */
const READ_LIMIT = 2000;
/** How many child folders have their disk reads in flight at once. */
const CHILD_BATCH = 16;

/**
 * Folders never entered: dependency trees, build output and virtual environments hold repositories that are nobody's project.
 * (A name starting with `.` is never entered either, and neither is a folder ending `-worktrees`, which is where linked
 * worktrees live: they resolve to their main checkout.)
 */
const SKIPPED_NAMES: ReadonlySet<string> = new Set([
  'node_modules',
  'vendor',
  'dist',
  'build',
  'target',
  'out',
  'coverage',
  'venv',
  'bower_components',
  '__pycache__',
  'Pods',
]);

const isSuggestibleName = (name: string): boolean =>
  !name.startsWith('.') && !SKIPPED_NAMES.has(name) && !name.endsWith('-worktrees');

export interface SuggestScanDeps {
  readonly browser: FolderBrowser;
  /** The folders of the registered projects, asked once at the start: a folder at or inside one is never suggested. */
  readonly projects: readonly { readonly path: string; readonly commonDirectory?: string }[];
  /** Whether the time allowed is spent (or the job was told to stop), asked before every folder is opened, probed or listed. */
  readonly expired?: () => boolean;
  /** Gives up waiting on one disk call that is stuck past the deadline (see `bound.ts`); `undefined` is "gave up". Default: waits. */
  readonly within?: <T>(work: Promise<T>) => Promise<T | undefined>;
  readonly maxFolders?: number;
}

/** A suggestion as the scan makes it: without `ferretsRan` (the scan knows nothing about ferrets), with the checkouts it folded. */
type ScannedSuggestion = Omit<ProjectSuggestion, 'ferretsRan' | 'lastActivity'> & {
  /** Every checkout folded into it (a repository's main folder and linked worktrees, or all of a group's): what "Not now" hides with it. */
  readonly checkouts: readonly string[];
};

export interface SuggestScanResult {
  /** Sorted by path. */
  readonly suggestions: readonly ScannedSuggestion[];
  readonly stoppedBy?: SuggestionStopReason;
}

/** One repository and every checkout of it the walk met (the main one and its linked worktrees). */
interface Unit {
  readonly common: string;
  readonly checkouts: string[];
  /** Where its remote points (`host/owner/name`), when a checkout's own `.git/config` said. */
  remote?: string;
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The checkout a unit is named and placed by: the main one when it was met, else the first by path. */
const primaryOf = (unit: Unit): string => {
  const main = dirname(unit.common);
  return unit.checkouts.includes(main) ? main : [...unit.checkouts].sort(byText)[0]!;
};

/**
 * Looks through the owner's home for folders worth offering as projects. Bounded breadth first: at most
 * {@link MAX_SUGGEST_DEPTH} names down, {@link MAX_SUGGEST_FOLDERS} folders inspected (opened or probed) and the caller's
 * clock, which also reaches every privacy look and every listing. A repository is never entered. EVERY open is of the very
 * folder that was listed: its real path and the held object's real path must equal the path the walk built from the listing
 * (a name swapped for a link since is refused) and it must sit on the home's disk, so the walk never leaves the home. The privacy policy is the folder explorer's and the repository scan's own (`folders/policy.ts`), applied to
 * every child before anything of it is read, and the walk stays on the home's disk.
 *
 * A folder is suggested when it is a repository, or a plain folder that directly holds one or more repositories (they fold into
 * it). A repository and its linked worktrees (the same git common directory) are ONE repository. A parent of a suggestion is
 * not suggested (a folder with a suggestion somewhere below it hands its own repositories out one by one), nor is the home or
 * a folder above it, nor a folder holding a registered project (its other repositories are offered one by one). What is a
 * project already, or inside one, is left out.
 */
export async function scanSuggestions(deps: SuggestScanDeps): Promise<SuggestScanResult> {
  const { browser } = deps;
  const spent = (): boolean => deps.expired?.() === true;
  const within = deps.within ?? (<T>(work: Promise<T>): Promise<T | undefined> => work);
  // Every step of the setup is inside the deadline too: a disk that never answers the home, the policy or the home's device
  // ends the scan saying why, instead of holding the job.
  const unfinished: SuggestScanResult = { suggestions: [], stoppedBy: 'time' };
  if (spent()) return unfinished;
  const setup = await within(
    (async () => {
      const there = await browser.home();
      return {
        there,
        made: await folderPolicy(browser, there, undefined, { remember: true, budget: { expired: spent } }),
      };
    })(),
  );
  if (setup === undefined) return unfinished;
  const { there: home, made: policy } = setup;
  // A project at the home or above holds nothing (see the registry): it hides no repository below it.
  const projects = deps.projects.filter(project => !isHomeOrAbove(project.path, home));
  const covered = (path: string): boolean => projects.some(project => isAtOrUnder(path, project.path));
  const holdsProject = (folder: string): boolean => projects.some(project => isAtOrUnder(project.path, folder));
  const ownedCommons = new Set(projects.flatMap(project => (project.commonDirectory ? [project.commonDirectory] : [])));
  const maxFolders = deps.maxFolders ?? MAX_SUGGEST_FOLDERS;

  const units = new Map<string, Unit>();
  let stoppedBy: SuggestionStopReason | undefined;
  let inspected = 0;
  /** The walk must end: the one cap is reached or the time is up. */
  let halted = false;
  /** Charges one folder inspection to the one cap; `false` (and the reason said) when it may not be done. */
  const charge = (): boolean => {
    if (halted) return false;
    if (inspected >= maxFolders) {
      stoppedBy ??= 'folders';
      halted = true;
      return false;
    }
    if (spent()) {
      stoppedBy ??= 'time';
      halted = true;
      return false;
    }
    inspected++;
    return true;
  };
  /** A folder is opened only as the very place the walk named, inside the home. */
  const exactly =
    (expected: string, atHome: boolean): FolderVerdict =>
    async real => {
      if (real !== expected || !isAtOrUnder(real, home)) return 'outside';
      return atHome ? undefined : await policy.verdict(real);
    };
  let homeDevice: string | undefined;
  let queue: string[] = [home];
  for (let depth = 0; depth < MAX_SUGGEST_DEPTH && queue.length > 0 && !halted; depth++) {
    const next: string[] = [];
    for (const abs of queue) {
      if (!charge()) break;
      const attempt = browser.open(abs, exactly(abs, depth === 0));
      const held = await within(attempt);
      if (held === undefined) {
        // Stuck past the deadline: given up on, and closed if it ever does come back.
        void attempt.then(late => (late.ok ? late.folder.close() : undefined)).catch(() => undefined);
        stoppedBy ??= 'time';
        halted = true;
        break;
      }
      if (!held.ok) continue;
      const folder = held.folder;
      try {
        // The disk is asked again of the HELD folder, not taken from the parent's listing: it must be the home's disk.
        const asked = await within(folder.device(''));
        if (asked === undefined && spent()) {
          stoppedBy ??= 'time';
          halted = true;
          break;
        }
        const device = asked;
        if (depth === 0) {
          homeDevice = device;
          if (homeDevice === undefined) return spent() ? unfinished : { suggestions: [] };
        } else if (device === undefined || device !== homeDevice) continue;
        const read = await within(folder.entries(READ_LIMIT, { expired: spent }));
        if (read === undefined) {
          // Unreadable, or given up on past the deadline: the latter ends the walk, and says why.
          if (spent()) {
            stoppedBy ??= 'time';
            halted = true;
          }
          continue;
        }
        // More names than were read (or a listing cut by the clock): a repository past the cut is unseen, and that is said.
        if (read.more) stoppedBy ??= spent() ? 'time' : 'names';
        const children = read.entries
          .filter(entry => entry.kind === 'directory' && isSuggestibleName(entry.name))
          .map(entry => ({ name: entry.name, abs: `${folder.real === '/' ? '' : folder.real}/${entry.name}` }))
          .filter(child => !covered(child.abs));
        const looked = new Map<string, { git: string | undefined; config?: string; repo: boolean } | 'skip'>();
        for (let at = 0; at < children.length && !halted; ) {
          // Each child probed is charged first: a wide folder cannot cost more than the one cap says.
          const batch: typeof children = [];
          while (batch.length < CHILD_BATCH && at < children.length && charge()) batch.push(children[at++]!);
          if (batch.length === 0) break;
          const probes = Promise.all(
            batch.map(async child => {
              // The same disk only, and only a folder the policy accepts in full is probed (not even for a `.git`).
              const device = await folder.device(child.name);
              const look = device === homeDevice ? await policy.childLook(child.abs) : undefined;
              if (look === undefined || look.verdict !== undefined || !look.complete) {
                looked.set(child.name, 'skip');
                return;
              }
              if (!(await folder.hasGit(child.name))) {
                looked.set(child.name, { git: undefined, repo: false });
                return;
              }
              const [git, config] = await Promise.all([
                folder.readText(`${child.name}/.git`, GITFILE_READ_LIMIT),
                folder.readText(`${child.name}/.git/config`, CONFIG_READ_LIMIT),
              ]);
              looked.set(child.name, { git, ...(config === undefined ? {} : { config }), repo: true });
            }),
          );
          if ((await within(probes)) === undefined) {
            stoppedBy ??= 'time';
            halted = true;
          }
        }
        for (const child of children) {
          const found = looked.get(child.name);
          if (found === undefined || found === 'skip') continue;
          if (!found.repo) {
            if (depth + 1 < MAX_SUGGEST_DEPTH) next.push(child.abs);
            continue;
          }
          const common =
            found.git === undefined
              ? `${child.abs}/.git`
              : (commonDirOfGitFile(found.git, child.abs) ?? `${child.abs}/.git`);
          // Another checkout of a repository a project already is: that project's, never a new suggestion.
          if (ownedCommons.has(common)) continue;
          const unit = units.get(common) ?? { common, checkouts: [] };
          unit.checkouts.push(child.abs);
          unit.remote ??= remoteLabelOfConfig(found.config);
          units.set(common, unit);
        }
      } finally {
        // Closing is waited for only as long as the deadline allows; a close that never comes back is left to finish by itself.
        await within(folder.close());
      }
    }
    queue = next;
  }

  // Time that ran out anywhere on the way (a probe that stopped, a listing cut short, the very last batch) is said, even when
  // nothing noticed it at the moment: an end-of-walk look is the one place that cannot miss a case.
  if (spent()) stoppedBy ??= 'time';

  const all = [...units.values()].map(unit => ({ unit, path: primaryOf(unit) }));
  const named = (unit: Unit): string => basename(primaryOf(unit));
  const asRepo = (item: { unit: Unit; path: string }): ScannedSuggestion => ({
    path: item.path,
    name: basename(item.path),
    kind: 'repo',
    tier: item.unit.remote === undefined ? 'git' : 'remote',
    ...(item.unit.remote === undefined ? {} : { remote: item.unit.remote }),
    repoCount: 1,
    repoNames: [named(item.unit)],
    checkouts: [...item.unit.checkouts].sort(byText),
  });

  // A repository's parent folder is the candidate; the home (or above) and a folder holding a project never are.
  const byParent = new Map<string, typeof all>();
  const chosen: ScannedSuggestion[] = [];
  for (const item of all) {
    const parent = dirname(item.path);
    if (isHomeOrAbove(parent, home) || holdsProject(parent)) chosen.push(asRepo(item));
    else byParent.set(parent, [...(byParent.get(parent) ?? []), item]);
  }
  // Deepest first, so a folder is judged after everything below it: a parent of a suggestion is not suggested.
  for (const [parent, items] of [...byParent].sort((a, b) => b[0].split('/').length - a[0].split('/').length)) {
    if (chosen.some(other => other.path !== parent && isAtOrUnder(other.path, parent))) {
      chosen.push(...items.map(asRepo));
      continue;
    }
    const names = items.map(item => named(item.unit)).sort(byText);
    chosen.push({
      path: parent,
      name: basename(parent),
      kind: 'folder',
      tier: items.some(item => item.unit.remote !== undefined) ? 'remote' : 'git',
      repoCount: items.length,
      repoNames: names.slice(0, MAX_SUGGESTION_REPO_NAMES),
      checkouts: items.flatMap(item => item.unit.checkouts).sort(byText),
    });
  }
  chosen.sort((a, b) => byText(a.path, b.path));
  // The candidate cache is bounded on its own, and held larger than one answer plus every folder that can be put off.
  if (chosen.length > MAX_SUGGESTION_CANDIDATES) {
    chosen.length = MAX_SUGGESTION_CANDIDATES;
    stoppedBy ??= 'suggestions';
  }
  return { suggestions: chosen, ...(stoppedBy === undefined ? {} : { stoppedBy }) };
}
