import { resolve } from 'node:path';
import {
  MAX_CHECKOUT_PATHS,
  MAX_PROJECT_REPOS,
  type ProjectRepo,
  type RepoTruncation,
} from '../../../contract/index.ts';
import { belowHome, isAtOrUnder } from '../folders/fence.ts';
import { folderPolicy } from '../folders/policy.ts';
import type { FolderBrowser, FolderVerdict, HeldFolder } from '../folders/port.ts';
import { describeRemoteVia, remoteUrlOfConfig } from './remote.ts';
import { type HostOf, onceEach } from './ssh-alias.ts';

/** How far below the project folder a repository is looked for: a repository at most this many names down (the folder itself is 0). */
const MAX_SCAN_DEPTH = 5;
/** The most folders one scan opens: the bound that keeps a huge tree from holding the daemon. */
export const MAX_SCAN_FOLDERS = 4000;
/** The most names read from one folder. */
const READ_LIMIT = 2000;
/** How many child folders have their disk reads in flight at once: a wide folder is read in rounds of this many. */
const CHILD_BATCH = 16;
/** The most of a `.git/config` that is read. */
export const CONFIG_READ_LIMIT = 64 * 1024;
/** The most of a work tree's `.git` file (one `gitdir: <path>` line) that is read. */
export const GITFILE_READ_LIMIT = 4 * 1024;

/** Folders never entered: a dependency tree holds repositories that are not the owner's. */
const SKIPPED = new Set(['node_modules']);
/** A top-level clone must be a folder the scan will enter. */
export const isScannableRepoName = (name: string): boolean => !name.startsWith('.') && !SKIPPED.has(name);

export interface ScanDeps {
  /** B6's folder port: holds folders open, never lists a link, refuses a folder the verdict does not accept. */
  readonly browser: FolderBrowser;
  /** Read history only for an accepted checkout that has no remote. */
  readonly rootCommits?: (root: string) => Promise<readonly string[] | undefined>;
  /**
   * The outside-home decision (`outside-gate.ts`), made on the project folder's RESOLVED real place before anything is held or
   * walked: a refusal is the error it throws and nothing is read. Asked once per scan, and only when the resolved folder is
   * outside the home. Without one, a project folder anywhere is scanned (an owner-side caller that is already ungoverned).
   */
  readonly outsideHome?: () => Promise<void>;
  /**
   * Where an SSH host nickname (`github-acorn` in `git@github-acorn:Org/repo.git`) really goes. Asked once per distinct
   * nickname per scan. Without one, a remote reads by the host as written, so a nickname is not recognised as GitHub.
   */
  readonly hostOf?: HostOf;
  /**
   * Told how far the walk has got after every folder it opens and every checkout it takes in: the folders opened so far and
   * the repositories found so far (checkouts of one repository count once). The walk's own counts, never an estimate.
   */
  readonly progress?: (counts: { readonly foldersChecked: number; readonly reposFound: number }) => void;
  /**
   * Whether the caller's time is spent, asked before each folder is opened: the walk then stops where it stands and says it
   * did not see everything (`truncatedBy: 'time'`, its own word beside the folder bound's `'folders'`), keeping
   * what it found. Without one the walk runs to its own bounds. The plain GET has one so it answers inside the server's
   * idle timeout; the job (the wizard's scan) has none, it reports counts while it walks.
   */
  readonly expired?: () => boolean;
}

export interface ScanResult {
  /** One entry per REPOSITORY (checkouts of one repository grouped; `path` is the first), sorted by path. */
  readonly repos: readonly Omit<ProjectRepo, 'account'>[];
  /** Every checkout the scan found, as a path relative to the project folder, sorted: a repository grouped away still has its place here. */
  readonly checkoutPaths: readonly string[];
  /**
   * The scan did not see everything: a bound was reached, the project folder was refused (the skip list, a private or
   * sign-in folder) or is not there, a folder could not be read, or a folder on another disk was left out. What it found is
   * true, but what it did not find is NOT known to be gone, so it must never be taken as the whole list.
   */
  readonly truncated: boolean;
  /** Why, when `truncated`: a bound on folders, more repositories than are kept, or something refused or unreadable. */
  readonly truncatedBy?: RepoTruncation;
}

const sorted = (paths: readonly string[]): string[] => [...paths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

/** What a scan that saw nothing answers. */
const NOTHING: ScanResult = { repos: [], checkoutPaths: [], truncated: true, truncatedBy: 'refused' };

/** One repository and the checkouts of it found so far. */
interface Group {
  /** The first checkout by path: where the repository is listed. */
  rel: string;
  remote: { remote: string; provider?: ProjectRepo['provider']; via?: string; viaPort?: number } | undefined;
  /** The checkout `remote` was read from: the first by path that has one, whatever order the checkouts were taken in. */
  remoteRel: string;
  checkouts: number;
  /** Where each of those checkouts is, relative to the project folder. */
  rels: string[];
  /** Every Git common directory those checkouts really have, and which of them are a checkout's own `.git` (no news to a reader). */
  commons: Set<string>;
  own: Set<string>;
  /** The root commits of the first remote-less checkout that had them: what names the group when it has no remote. */
  rootCommits?: readonly string[];
}

/** What a checkout's `.git` says, read before the checkout is taken in so `take` does no disk read of its own. */
interface GitReads {
  readonly config: string | undefined;
  readonly gitFile: string | undefined;
}

/** The text of a work tree's `.git` file, `gitdir: <path>`: the repository's common folder, whatever work tree it is. */
export const commonDirOfGitFile = (text: string, checkout: string): string | undefined => {
  const gitdir = /^gitdir:\s*(.+)$/mu.exec(text)?.[1]?.trim();
  if (gitdir === undefined || gitdir === '') return undefined;
  const absolute = resolve(checkout, gitdir);
  const linked = absolute.lastIndexOf('/worktrees/');
  return linked > 0 ? absolute.slice(0, linked) : absolute;
};

/**
 * Finds the git repositories inside a project folder: breadth first, at most {@link MAX_SCAN_DEPTH} levels down, at most
 * {@link MAX_SCAN_FOLDERS} folders opened and {@link MAX_PROJECT_REPOS} REPOSITORIES kept.
 *
 * Checkouts of one repository are ONE repository: clones of the same GitHub address (an SSH nickname such as
 * `github-acorn` is looked up with `ssh -G`, once per nickname), or a repository and its linked work trees (by the common
 * git folder, else by checkout). A repository past the cap is not listed and the answer says `repos`; the checkouts of one
 * already listed keep being counted. The answer says `folders` when the folder bound cut the walk, and `refused` for
 * anything else not seen.
 *
 * The privacy policy is B6's, the one the folder explorer uses (`folders/policy.ts`), applied to the project folder and to
 * EVERY child before anything of it is looked at (not even for a `.git`): a folder whose real place is outside the project,
 * is in a tree no project is read from (`/proc`, the nix store, …), is a private folder (a link to `~/.ssh` included) or
 * another user's home, or holds a sign-in file is skipped unprobed. A project can be anywhere on the disk, but it stays on
 * ONE disk, as `find -xdev` does: a child folder on another device than the project folder is not entered, and the answer
 * is `truncated`. A project folder that is itself a link is refused, and no link below it is ever listed. Hidden folders and
 * `node_modules` are not entered, and a repository is not entered either (a project folder that is itself a repository
 * answers just itself). Each `.git/config` is read through the folder the repository was found in, never by name again.
 */
export async function scanRepos(root: string, deps: ScanDeps): Promise<ScanResult> {
  const { browser } = deps;
  const nothing = NOTHING;
  const hostOf = onceEach(deps.hostOf ?? (async () => null));
  // The project folder itself must not be a link: what a link at the project folder reaches is not the project.
  if ((await browser.leaf(root)) !== 'present') return nothing;
  const [rootReal] = await browser.realPaths([root]);
  if (rootReal === undefined) return nothing;
  const home = await browser.home();
  const policy = await folderPolicy(browser, home, deps.outsideHome, { remember: true });
  // The decision is on where the folder REALLY is, not how it was spelled: a stored spelling under the home can resolve out of it.
  if (belowHome(rootReal, home) === undefined) await policy.enterOutside();
  // The project folder and every ancestor down from the anchor are screened BEFORE the folder is opened or listed: one whose
  // sign-in look saw only part of its names is not proved safe, so nothing new is read from below it and the answer is the
  // truncated "saw nothing" one (stored repositories and account links are kept, never pruned). The owner's home is the
  // anchor and is not looked at.
  if (!(await policy.look(rootReal)).complete) return nothing;
  const inside =
    (judge: FolderVerdict): FolderVerdict =>
    async real =>
      isAtOrUnder(real, rootReal) ? judge(real) : 'outside';
  const verdict = inside(policy.verdict);
  const childLook = async (real: string) =>
    isAtOrUnder(real, rootReal) ? policy.childLook(real) : { verdict: 'outside' as const, complete: true };

  const groups = new Map<string, Group>();
  /** Every name a checkout is known by (its GitHub address, its common git folder) to the group that holds it. */
  const names = new Map<string, Group>();
  const checkoutPaths: string[] = [];
  const reasons = new Set<RepoTruncation>();
  /** Takes one checkout in: joins the group one of its names already belongs to, or starts one while there is room. */
  const take = async (rel: string, abs: string, reads: GitReads): Promise<void> => {
    const { config, gitFile } = reads;
    const url = config === undefined ? undefined : remoteUrlOfConfig(config);
    const remote = url === undefined ? undefined : await describeRemoteVia(url, hostOf);
    const rootCommits = remote === undefined ? await deps.rootCommits?.(abs) : undefined;
    const common = gitFile === undefined ? `${abs}/.git` : (commonDirOfGitFile(gitFile, abs) ?? `${abs}/.git`);
    const mine = [
      ...(remote === undefined
        ? []
        : [`remote:${remote.provider === 'github' ? remote.remote.toLowerCase() : remote.remote}`]),
      `dir:${common}`,
    ];
    checkoutPaths.push(rel);
    // A checkout can bridge two groups started apart (a work tree seen before its repository has a remote): they are one.
    const known = [...new Set(mine.map(name => names.get(name)).filter(group => group !== undefined))];
    let group = known[0];
    if (group === undefined) {
      if (groups.size === MAX_PROJECT_REPOS) {
        reasons.add('repos');
        return;
      }
      group = { rel, remote, remoteRel: rel, checkouts: 0, rels: [], commons: new Set(), own: new Set() };
      groups.set(rel, group);
    }
    for (const other of known.slice(1)) {
      group.checkouts += other.checkouts;
      group.rels.push(...other.rels);
      for (const name of other.commons) group.commons.add(name);
      for (const name of other.own) group.own.add(name);
      adopt(group, other.remote, other.remoteRel);
      groups.delete(other.rel);
      for (const [name, owner] of names) if (owner === other) names.set(name, group);
      first(group, other.rel);
    }
    group.checkouts++;
    group.rels.push(rel);
    group.commons.add(common);
    group.own.add(`${abs}/.git`);
    adopt(group, remote, rel);
    group.rootCommits ??= rootCommits;
    first(group, rel);
    for (const name of mine) names.set(name, group);
    deps.progress?.({ foldersChecked: opened, reposFound: groups.size });
  };
  /** The two reads a checkout needs, side by side: its `.git/config` and its `.git` (a work tree's file). */
  const readGit = async (folder: HeldFolder, inside: string): Promise<GitReads> => {
    const [config, gitFile] = await Promise.all([
      folder.readText(`${inside}.git/config`, CONFIG_READ_LIMIT),
      folder.readText(`${inside}.git`, GITFILE_READ_LIMIT),
    ]);
    return { config, gitFile };
  };
  /**
   * The remote a group shows is its first checkout by path that has one. Checkouts are taken in listing order (breadth first,
   * each folder's names as the disk lists them, unsorted), which is not the order of their paths: "first taken" would let a
   * plain https clone listed early hide the nickname a path-earlier checkout was cloned on.
   */
  const adopt = (group: Group, remote: Group['remote'], rel: string): void => {
    if (remote === undefined) return;
    if (group.remote !== undefined && group.remoteRel <= rel) return;
    group.remote = remote;
    group.remoteRel = rel;
  };
  /** The group is listed at its first checkout by path. */
  const first = (group: Group, rel: string): void => {
    if (rel >= group.rel) return;
    groups.delete(group.rel);
    group.rel = rel;
    groups.set(rel, group);
  };
  // TWO facts, kept apart: `reasons` is what the answer says (something was not seen, and why), `stop` is what ends the walk
  // (the folder bound was reached, or there is nothing to walk from). A skipped mount, an unreadable folder or a repository
  // past the cap only adds a reason: the rest of the same disk is still walked.
  let stop = false;
  let opened = 0;
  let rootDevice: string | undefined;
  let queue: { abs: string; rel: string }[] = [{ abs: rootReal, rel: '.' }];
  for (let depth = 0; depth < MAX_SCAN_DEPTH && queue.length > 0 && !stop; depth++) {
    const next: { abs: string; rel: string }[] = [];
    for (const item of queue) {
      if (stop) break;
      if (opened === MAX_SCAN_FOLDERS) {
        reasons.add('folders');
        stop = true;
        break;
      }
      if (deps.expired?.() === true) {
        reasons.add('time');
        stop = true;
        break;
      }
      opened++;
      deps.progress?.({ foldersChecked: opened, reposFound: groups.size });
      const held = await browser.open(item.abs, verdict);
      if (!held.ok) {
        // A child refused on principle (outside, private) is a decision; any other refusal is a folder that could not be
        // read. The PROJECT folder refused for any reason is a scan that saw nothing, never "an empty project".
        if (depth === 0 || (held.reason !== 'outside' && held.reason !== 'private')) reasons.add('refused');
        if (depth === 0) stop = true;
        continue;
      }
      const folder = held.folder;
      try {
        if (depth === 0) {
          rootDevice = await folder.device('');
          if (rootDevice === undefined) {
            reasons.add('refused');
            stop = true;
            continue;
          }
        }
        if (depth === 0 && (await folder.lookup('.git')) === 'present') {
          await take('.', folder.real, await readGit(folder, ''));
          break;
        }
        const read = await folder.entries(READ_LIMIT);
        if (read === undefined) {
          reasons.add('refused');
          continue;
        }
        if (read.more) reasons.add('refused');
        const children = read.entries.filter(entry => entry.kind === 'directory' && isScannableRepoName(entry.name));
        // The disk reads of a wide folder's children run a few at a time (never more than `CHILD_BATCH`), then every
        // decision below is made one child at a time in listing order, exactly as before: only the waiting overlaps. Each
        // child's own steps stay in order: its device first, its names read for a sign-in file only if it is on this disk,
        // and its `.git` (and what is in it) read only once the policy has accepted it.
        const asked = new Map<
          string,
          {
            device: string | undefined;
            look: Awaited<ReturnType<typeof childLook>> | undefined;
            /** `undefined` when the child holds no `.git` (or was not accepted, so was never probed). */
            git: GitReads | undefined;
          }
        >();
        for (let at = 0; at < children.length; at += CHILD_BATCH) {
          // A spent clock ends the batches: what was already read is still decided below, up to the clock's next look.
          if (deps.expired?.() === true) {
            reasons.add('time');
            stop = true;
            break;
          }
          await Promise.all(
            children.slice(at, at + CHILD_BATCH).map(async entry => {
              const abs = `${folder.real === '/' ? '' : folder.real}/${entry.name}`;
              // One disk only, told BEFORE anything of the folder is read: a folder on another device (a mount, a network or
              // cloud drive) is not entered, not probed and its names are not read for a sign-in file (a dead mount can hang a read).
              const device = await folder.device(entry.name);
              // Then the policy: nothing is probed (not even for a `.git`) in a folder it does not accept.
              const look = device === rootDevice ? await childLook(abs) : undefined;
              const accepted = look !== undefined && look.verdict === undefined && look.complete;
              const git =
                accepted && (await folder.hasGit(entry.name)) ? await readGit(folder, `${entry.name}/`) : undefined;
              asked.set(entry.name, { device, look, git });
            }),
          );
        }
        for (const entry of children) {
          const abs = `${folder.real === '/' ? '' : folder.real}/${entry.name}`;
          if (deps.expired?.() === true) {
            reasons.add('time');
            stop = true;
            break;
          }
          const { device, look, git } = asked.get(entry.name) ?? { device: undefined, look: undefined, git: undefined };
          if (device !== rootDevice || look === undefined) {
            reasons.add('refused');
            continue;
          }
          if (look.verdict !== undefined) continue;
          // A folder whose names the sign-in look could not read to the end is NOT proved safe: not indexed, not entered, and
          // the answer says it did not see everything (so stored repositories and account links are kept, never pruned).
          if (!look.complete) {
            reasons.add('refused');
            continue;
          }
          const rel = item.rel === '.' ? entry.name : `${item.rel}/${entry.name}`;
          if (git !== undefined) await take(rel, abs, git);
          else if (depth + 1 < MAX_SCAN_DEPTH) next.push({ abs, rel });
        }
      } finally {
        await folder.close();
      }
    }
    queue = next;
  }

  const repos: Omit<ProjectRepo, 'account'>[] = [...groups.values()]
    .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
    .map(group => ({
      path: group.rel,
      ...(group.remote ?? {}),
      // Root commits name only a repository with no remote: a group with one is named by it, whichever checkout came first.
      ...(group.remote !== undefined || group.rootCommits === undefined ? {} : { rootCommits: [...group.rootCommits] }),
      ...(group.checkouts > 1
        ? { checkouts: group.checkouts, checkoutPaths: sorted(group.rels).slice(0, MAX_CHECKOUT_PATHS) }
        : {}),
      // Written only when it says something the checkouts' own `.git` folders do not: a work tree whose repository lives elsewhere.
      ...([...group.commons].some(common => !group.own.has(common))
        ? { commonDirectories: sorted([...group.commons]).slice(0, MAX_CHECKOUT_PATHS) }
        : {}),
    }));
  const truncatedBy = (['folders', 'time', 'repos', 'refused'] as const).find(reason => reasons.has(reason));
  return {
    repos,
    checkoutPaths: sorted(checkoutPaths),
    truncated: truncatedBy !== undefined,
    ...(truncatedBy === undefined ? {} : { truncatedBy }),
  };
}
