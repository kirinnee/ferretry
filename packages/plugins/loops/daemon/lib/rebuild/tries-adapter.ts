/**
 * TRIES IN GIT over the kernel's spawn. The loop's folder is a detached worktree of the lead's repository at
 * `loops/<task>-g<generation>` in Ferretry's own worktrees root, so nothing in the lead's folder (files, branch, index) changes at
 * any step of a run. Each try is saved under a ref and only then does the folder go back to the base; a restart at any step goes
 * on and loses nothing. Hooks and signing are switched off for every call (`try-git.ts`).
 */
import { err, ok, type Result } from '@ferretry/std';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { RootHandle } from '@ferretry/kernel/contract';
import type { Squashed, TryFolder, TryRun, Tries } from './ports.ts';
import { tidyFolder, type ToolHost } from './tidy.ts';
import { keepCommit, resolveCommit, snapshotTree, treeOf, tryGit, writeCommit, type TryGit } from './try-git.ts';
import {
  branchOf,
  CHECKS_EXCLUDE,
  checkRun,
  folderName,
  isSha,
  landing,
  LOOPS_FOLDER,
  parseStatus,
  tryRef,
} from './tries.ts';

export interface TriesHost extends ToolHost {
  /** The lead's own work folder, as a fenced root handle: the repository the worktree is cut from. */
  readonly work: (ferret: FerretId) => RootHandle;
  /** Ferretry's own worktrees root, where every folder of a loop lives. */
  readonly worktrees: () => RootHandle;
}

/** A tool may take this long (a formatter on a big tree), then it is ended. */
const TOOL_MS = 10 * 60_000;
/** A name that keeps other files already: `try-3-2`, `try-3-3` ... up to here. */
const MOST_VARIANTS = 50;

interface Reach {
  /** Git in the lead's folder: it is only the repository, never changed in its files, branch or index. */
  readonly git: TryGit;
}

export function triesAdapter(host: TriesHost): Tries {
  /** The lead's folder as a place inside its work root; the loop never reaches outside what the lead could. */
  const reach = (run: TryRun): Result<Reach, string> => {
    const valid = checkRun(run);
    if (!valid.ok) return valid;
    const base = host.work(run.lead as FerretId).resolve('');
    if (!base.ok) return err('the lead has no work folder');
    if (run.folder !== base.value && !run.folder.startsWith(`${base.value}/`))
      return err('the folder is outside the lead’s work folder');
    return ok({ git: tryGit(host, run.folder) });
  };

  const inside = (...parts: string[]) => host.worktrees().resolve([LOOPS_FOLDER, ...parts].join('/'));
  const folderOf = (run: TryRun) => inside(folderName(run));

  /** Is this folder one of the lead's repository's own worktrees (and not some other folder of the same name)? */
  const isWorktreeOf = async (repo: TryGit, dir: TryGit): Promise<boolean> => {
    const mine = await repo.call(['rev-parse', '--path-format=absolute', '--git-common-dir']);
    const there = await dir.call(['rev-parse', '--path-format=absolute', '--git-common-dir']);
    return mine.code === 0 && there.code === 0 && mine.out.trim() === there.out.trim();
  };

  /** Takes a run's folder away, whole: git's own removal first, then whatever it left. The saved tries are refs and stay. */
  const dropFolder = async (at: Reach, name: string): Promise<void> => {
    const dir = inside(name);
    if (!dir.ok) return;
    await at.git.call(['worktree', 'remove', '--force', dir.value]);
    if ((await host.worktrees().lstat(dir.value)) !== undefined) await host.worktrees().remove(dir.value);
    await at.git.call(['worktree', 'prune']);
  };

  /** What an ended run of the same task left after a crash: an older generation can never be the one that runs now, and only a folder of THIS repository is proved ours. */
  const dropOlderRuns = async (at: Reach, run: TryRun): Promise<void> => {
    const loops = host.worktrees().resolve(LOOPS_FOLDER);
    if (!loops.ok || (await host.worktrees().stat(loops.value)) === undefined) return;
    const same = new RegExp(`^${run.task.replaceAll('.', '\\.')}-g([0-9]+)$`, 'u');
    for (const name of await host.worktrees().list(loops.value)) {
      const older = same.exec(name);
      const dir = inside(name);
      if (older === null || Number(older[1]) >= run.generation || !dir.ok) continue;
      if (await isWorktreeOf(at.git, tryGit(host, dir.value))) await dropFolder(at, name);
    }
  };

  const saveTry = async (git: TryGit, run: TryRun, base: string, n: number): Promise<Result<void, string>> => {
    const tree = await snapshotTree(git, base);
    if (!tree.ok) return tree;
    const baseTree = await treeOf(git, base);
    if (!baseTree.ok) return baseTree;
    // Nothing stands there that the base does not have: nothing to keep.
    if (tree.value === baseTree.value) return ok(undefined);
    for (let variant = 1; variant <= MOST_VARIANTS; variant += 1) {
      const ref = tryRef(run, n, variant);
      const held = await git.call(['rev-parse', '--verify', '--quiet', `${ref}^{tree}`]);
      if (held.code === 0 && held.out.trim() === tree.value) return ok(undefined);
      if (held.code === 0) continue;
      const made = await writeCommit(git, host, {
        tree: tree.value,
        parents: [base],
        message: `try ${String(n)} of ${run.task}, run ${String(run.generation)}`,
      });
      if (!made.ok) return made;
      const kept = await git.must(['update-ref', ref, made.value, '']);
      return kept.ok ? ok(undefined) : kept;
    }
    return err(`try ${String(n)} has been saved ${String(MOST_VARIANTS)} times with different files`);
  };

  const folderFor = (run: TryRun, base: string, git: TryGit): TryFolder => ({
    path: git.cwd,
    reset: async n => {
      const saved = await saveTry(git, run, base, n);
      if (!saved.ok) return saved;
      const back = await git.must(['reset', '--hard', base]);
      if (!back.ok) return back;
      // Untracked files go; ignored ones (node_modules) stay, so the next try does not install again.
      const clean = await git.must(['clean', '-ffd']);
      return clean.ok ? ok(undefined) : clean;
    },
    leftovers: async () => {
      const status = await git.call(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.', CHECKS_EXCLUDE]);
      return status.code === 0 ? parseStatus(status.out) : [];
    },
    squash: async message => {
      const tree = await snapshotTree(git, base);
      if (!tree.ok) return tree;
      const baseTree = await treeOf(git, base);
      if (!baseTree.ok) return baseTree;
      if (tree.value === baseTree.value) return ok<Squashed>({ kind: 'nothing-changed' });
      const made = await keepCommit(git, host, run, { tree: tree.value, parents: [base], message });
      return made.ok ? ok<Squashed>({ kind: 'commit', sha: made.value }) : made;
    },
    tidy: async (sha, commands, message) =>
      await tidyFolder({ host, git, run, sha, commands, message, timeoutMs: TOOL_MS }),
  });

  return {
    open: async (run, base) => {
      const at = reach(run);
      if (!at.ok) return at;
      if (!isSha(base)) return err('the base is not a full commit id');
      if ((await resolveCommit(at.value.git, base)) === undefined)
        return err(`the base commit ${base.slice(0, 10)} is not in the repository`);
      const dir = folderOf(run);
      if (!dir.ok) return err(dir.error);
      try {
        await dropOlderRuns(at.value, run);
        const git = tryGit(host, dir.value);
        // Git makes the folders above it; the worktrees root is the only place it is ever made in.
        if ((await host.worktrees().lstat(dir.value)) === undefined) {
          await at.value.git.call(['worktree', 'prune']);
          const added = await at.value.git.must(['worktree', 'add', '--detach', dir.value, base]);
          if (!added.ok) return added;
        } else if (!(await isWorktreeOf(at.value.git, git))) {
          return err('the loop’s folder name is taken by something that is not its folder');
        }
        return ok(folderFor(run, base, git));
      } catch (error) {
        return err(`the loop’s folder could not be made: ${String(error).slice(0, 200)}`);
      }
    },
    land: async (run, sha) => {
      const at = reach(run);
      if (!at.ok) return at;
      const { git } = at.value;
      const commit = isSha(sha) ? await resolveCommit(git, sha) : undefined;
      if (commit === undefined) return err('the commit to land is not in the repository');
      const branch = branchOf(run.task);
      const ref = `refs/heads/${branch}`;
      const current = await resolveCommit(git, ref);
      const behind = async (older: string, newer: string): Promise<boolean> =>
        (await git.call(['merge-base', '--is-ancestor', older, newer])).code === 0;
      const how = landing({
        current,
        sha: commit,
        currentIsBehind: current !== undefined && (await behind(current, commit)),
        shaIsBehind: current !== undefined && (await behind(commit, current)),
      });
      if (how === 'same' || how === 'behind') return ok({ branch });
      if (how === 'apart')
        return err(`${branch} holds other work than this commit and is left as it is; nothing was moved`);
      const shown = await git.must(['worktree', 'list', '--porcelain']);
      if (shown.ok && shown.value.split('\n').includes(`branch ${ref}`))
        return err(`${branch} is checked out in a folder, so it is left as it is`);
      const moved = await git.must(['update-ref', ref, commit, current ?? '']);
      return moved.ok ? ok({ branch }) : moved;
    },
    close: async run => {
      try {
        const at = reach(run);
        if (!at.ok) return;
        await dropFolder(at.value, folderName(run));
      } catch {
        // what is left is taken at the next open of this task; the saved tries are refs and are what matters
      }
    },
  };
}
