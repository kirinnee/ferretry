import { basename, dirname } from 'node:path';
import {
  MAX_SUGGESTION_REPO_NAMES,
  MAX_SUGGESTIONS,
  type ProjectSuggestion,
  type SuggestionStopReason,
} from '../../../contract/index.ts';
import { isAtOrUnder, isHomeOrAbove } from '../folders/fence.ts';
import { folderPolicy } from '../folders/policy.ts';
import type { FolderBrowser } from '../folders/port.ts';
import { commonDirOfGitFile, GITFILE_READ_LIMIT } from '../repos/scan.ts';

/** How far below the home a repository is looked for: a repository at most this many names down (`~/a/b/c/repo` is 4). */
const MAX_SUGGEST_DEPTH = 4;
/** The most folders one suggestion scan opens: the bound that keeps a big home from holding the daemon. */
const MAX_SUGGEST_FOLDERS = 3000;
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
  /** Whether the time allowed is spent, asked before each folder is opened. */
  readonly expired?: () => boolean;
  readonly maxFolders?: number;
}

export interface SuggestScanResult {
  /** Without `ferretsRan`: the scan knows nothing about ferrets (the service adds that). Sorted by path. */
  readonly suggestions: readonly Omit<ProjectSuggestion, 'ferretsRan'>[];
  readonly stoppedBy?: SuggestionStopReason;
}

/** One repository and every checkout of it the walk met (the main one and its linked worktrees). */
interface Unit {
  readonly common: string;
  readonly checkouts: string[];
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The checkout a unit is named and placed by: the main one when it was met, else the first by path. */
const primaryOf = (unit: Unit): string => {
  const main = dirname(unit.common);
  return unit.checkouts.includes(main) ? main : [...unit.checkouts].sort(byText)[0]!;
};

/**
 * Looks through the owner's home for folders worth offering as projects. Bounded breadth first: at most
 * {@link MAX_SUGGEST_DEPTH} names down, {@link MAX_SUGGEST_FOLDERS} folders opened and the caller's clock. A repository is
 * never entered. The privacy policy is the folder explorer's and the repository scan's own (`folders/policy.ts`), applied to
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
  const home = await browser.home();
  const policy = await folderPolicy(browser, home, undefined, { remember: true });
  // A project at the home or above holds nothing (see the registry): it hides no repository below it.
  const projects = deps.projects.filter(project => !isHomeOrAbove(project.path, home));
  const covered = (path: string): boolean => projects.some(project => isAtOrUnder(path, project.path));
  const holdsProject = (folder: string): boolean => projects.some(project => isAtOrUnder(project.path, folder));
  const ownedCommons = new Set(projects.flatMap(project => (project.commonDirectory ? [project.commonDirectory] : [])));
  const maxFolders = deps.maxFolders ?? MAX_SUGGEST_FOLDERS;

  const units = new Map<string, Unit>();
  let stoppedBy: SuggestionStopReason | undefined;
  let opened = 0;
  let homeDevice: string | undefined;
  let queue: string[] = [home];
  for (let depth = 0; depth < MAX_SUGGEST_DEPTH && queue.length > 0 && stoppedBy === undefined; depth++) {
    const next: string[] = [];
    for (const abs of queue) {
      if (opened === maxFolders) {
        stoppedBy = 'folders';
        break;
      }
      if (deps.expired?.() === true) {
        stoppedBy = 'time';
        break;
      }
      opened++;
      const held = await browser.open(abs, depth === 0 ? async () => undefined : policy.verdict);
      if (!held.ok) continue;
      const folder = held.folder;
      try {
        if (depth === 0) {
          homeDevice = await folder.device('');
          if (homeDevice === undefined) return { suggestions: [] };
        }
        const read = await folder.entries(READ_LIMIT);
        if (read === undefined) continue;
        const children = read.entries
          .filter(entry => entry.kind === 'directory' && isSuggestibleName(entry.name))
          .map(entry => ({ name: entry.name, abs: `${folder.real === '/' ? '' : folder.real}/${entry.name}` }))
          .filter(child => !covered(child.abs));
        const looked = new Map<string, { git: string | undefined; repo: boolean } | 'skip'>();
        for (let at = 0; at < children.length; at += CHILD_BATCH) {
          if (deps.expired?.() === true) {
            stoppedBy = 'time';
            break;
          }
          await Promise.all(
            children.slice(at, at + CHILD_BATCH).map(async child => {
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
              looked.set(child.name, {
                git: await folder.readText(`${child.name}/.git`, GITFILE_READ_LIMIT),
                repo: true,
              });
            }),
          );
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
          units.set(common, unit);
        }
      } finally {
        await folder.close();
      }
    }
    queue = next;
  }

  const all = [...units.values()].map(unit => ({ unit, path: primaryOf(unit) }));
  const named = (unit: Unit): string => basename(primaryOf(unit));
  const asRepo = (item: { unit: Unit; path: string }): Omit<ProjectSuggestion, 'ferretsRan'> => ({
    path: item.path,
    name: basename(item.path),
    kind: 'repo',
    repoCount: 1,
    repoNames: [named(item.unit)],
  });

  // A repository's parent folder is the candidate; the home (or above) and a folder holding a project never are.
  const byParent = new Map<string, typeof all>();
  const chosen: Omit<ProjectSuggestion, 'ferretsRan'>[] = [];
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
      repoCount: items.length,
      repoNames: names.slice(0, MAX_SUGGESTION_REPO_NAMES),
    });
  }
  chosen.sort((a, b) => byText(a.path, b.path));
  if (chosen.length > MAX_SUGGESTIONS) {
    chosen.length = MAX_SUGGESTIONS;
    stoppedBy ??= 'suggestions';
  }
  return { suggestions: chosen, ...(stoppedBy === undefined ? {} : { stoppedBy }) };
}
