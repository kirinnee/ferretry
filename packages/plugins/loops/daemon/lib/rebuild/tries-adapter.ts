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
import {
  keepCommit,
  resetTo,
  resolveCommit,
  snapshotTree,
  treeOf,
  tryGit,
  writeCommit,
  type TryGit,
} from './try-git.ts';
import {
  baseRef,
  branchOf,
  CHECKS_EXCLUDE,
  checkRun,
  commitRef,
  endRef,
  folderName,
  isSha,
  landing,
  LOOPS_FOLDER,
  parseStatus,
  refRoot,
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

  /**
   * What stands in the folder, kept as a commit on `base` under the first of these names that does not already keep other files.
   * Answers the ref that holds it, or `undefined` when nothing stands there that the base does not have.
   */
  const keepStanding = async (
    git: TryGit,
    base: string,
    refFor: (variant: number) => string,
    message: string,
  ): Promise<Result<string | undefined, string>> => {
    const tree = await snapshotTree(git);
    if (!tree.ok) return tree;
    const baseTree = await treeOf(git, base);
    if (!baseTree.ok) return baseTree;
    // Nothing stands there that the base does not have: nothing to keep.
    if (tree.value === baseTree.value) return ok(undefined);
    for (let variant = 1; ; variant += 1) {
      const ref = refFor(variant);
      const held = await git.call(['rev-parse', '--verify', '--quiet', `${ref}^{tree}`]);
      if (held.code === 0 && held.out.trim() === tree.value) return ok(ref);
      if (held.code === 0) continue;
      const made = await writeCommit(git, host, { tree: tree.value, parents: [base], message });
      if (!made.ok) return made;
      const kept = await git.must(['update-ref', ref, made.value, '']);
      return kept.ok ? ok(ref) : kept;
    }
  };

  /** The try built in the round BEFORE `next` (the engine says which round begins): the ref names the round it was built in. */
  const saveTry = async (
    git: TryGit,
    run: TryRun,
    base: string,
    next: number,
  ): Promise<Result<string | undefined, string>> =>
    await keepStanding(
      git,
      base,
      variant => tryRef(run, next - 1, variant),
      `try ${String(next - 1)} of ${run.task}, run ${String(run.generation)}`,
    );

  /** The commit the run began on: the one `open` wrote down, else where the folder and the lead's own commit part ways. */
  const baseOf = async (at: Reach, git: TryGit, run: TryRun): Promise<Result<string, string>> => {
    const written = await resolveCommit(at.git, baseRef(run));
    if (written !== undefined) return ok(written);
    const lead = await at.git.must(['rev-parse', 'HEAD']);
    if (!lead.ok) return lead;
    return await git.must(['merge-base', 'HEAD', lead.value]);
  };

  /** The newest saved try of the run, by its full ref; `undefined` when none was saved. */
  const newestTry = async (at: Reach, run: TryRun): Promise<string | undefined> => {
    const shown = await at.git.call([
      'for-each-ref',
      '--sort=-refname',
      '--sort=-creatordate',
      '--count=1',
      '--format=%(refname)',
      `${refRoot(run)}/try-*`,
    ]);
    const name = shown.code === 0 ? shown.out.trim() : '';
    return name === '' ? undefined : name;
  };

  /**
   * Takes a run's folder away, but only after what stands in it is kept under a ref of the run (a run is stopped while its builder works),
   * and only a folder proved to be this repository's own. A save that fails leaves the folder where it is and says why. Only the
   * folder's OWN registration is removed: `worktree prune` would take the registrations of the owner's other worktrees whose folders are
   * away for a moment.
   */
  const dropFolder = async (
    at: Reach,
    run: TryRun,
  ): Promise<Result<{ readonly kept?: string | undefined }, string>> => {
    const dir = inside(folderName(run));
    if (!dir.ok) return ok({});
    let saved: string | undefined;
    if ((await host.worktrees().lstat(dir.value)) !== undefined) {
      const git = tryGit(host, dir.value);
      if (!(await isWorktreeOf(at.git, git)))
        return err(`${dir.value} is not a folder of this project’s repository, so it was left as it is`);
      const base = await baseOf(at, git, run);
      const stays = (why: string) =>
        err(`what stands in the folder could not be saved (${why}), so the folder stays: ${dir.value}`);
      if (!base.ok) return stays(base.error);
      const kept = await keepStanding(
        git,
        base.value,
        variant => endRef(run, variant),
        `what stood in the folder of ${run.task}, run ${String(run.generation)}, at its end`,
      );
      if (!kept.ok) return stays(kept.error);
      saved = kept.value;
    }
    await at.git.call(['worktree', 'remove', '--force', dir.value]);
    if ((await host.worktrees().lstat(dir.value)) !== undefined) await host.worktrees().remove(dir.value);
    return ok({ kept: saved ?? (await newestTry(at, run)) });
  };

  /** What an ended run of the same task left after a crash: an older generation can never be the one that runs now. Each folder is saved first and only one proved to be this repository's own is taken. */
  const dropOlderRuns = async (at: Reach, run: TryRun): Promise<void> => {
    const loops = host.worktrees().resolve(LOOPS_FOLDER);
    if (!loops.ok || (await host.worktrees().stat(loops.value)) === undefined) return;
    const same = new RegExp(`^${run.task.replaceAll('.', '\\.')}-g([0-9]+)$`, 'u');
    for (const name of await host.worktrees().list(loops.value)) {
      const older = same.exec(name);
      if (older === null || Number(older[1]) >= run.generation) continue;
      // One that cannot be saved or is not ours stays; the run that begins goes on all the same.
      await dropFolder(at, { ...run, generation: Number(older[1]) });
    }
  };

  const folderFor = (run: TryRun, base: string, git: TryGit): TryFolder => ({
    path: git.cwd,
    reset: async n => {
      const saved = await saveTry(git, run, base, n);
      if (!saved.ok) return saved;
      // Untracked files go; ignored ones (node_modules) stay, so the next try does not install again.
      return await resetTo(git, base);
    },
    leftovers: async () => {
      const status = await git.call([
        'status',
        '--porcelain=v1',
        '-z',
        '--untracked-files=all',
        '--',
        '.',
        CHECKS_EXCLUDE,
      ]);
      return status.code === 0 ? parseStatus(status.out) : [];
    },
    squash: async message => {
      // Off any branch the builder switched to, so nothing later can move it; the commit is made without touching a ref.
      await git.call(['checkout', '--detach']);
      const tree = await snapshotTree(git);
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
          // `--force`: the name may still be registered from a folder that is gone (a crash); only this one path is meant.
          const added = await at.value.git.must(['worktree', 'add', '--force', '--detach', dir.value, base]);
          if (!added.ok) return added;
        } else if (!(await isWorktreeOf(at.value.git, git))) {
          return err('the loop’s folder name is taken by something that is not its folder');
        }
        // Written once, so a close that finds only the folder knows the parent of what it saves.
        if ((await resolveCommit(at.value.git, baseRef(run))) === undefined)
          await at.value.git.call(['update-ref', baseRef(run), base, '']);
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
      // The commit is kept under its own ref in every case: the words of a pass name it when the branch stands elsewhere.
      const keptAs = commitRef(run, commit);
      if ((await resolveCommit(git, keptAs)) !== commit) {
        const kept = await git.must(['update-ref', keptAs, commit]);
        if (!kept.ok) return kept;
      }
      if (how === 'same') return ok({ branch });
      // The branch has gone on past the passed commit: it is left, and the lead is told it stands elsewhere, never that all is well.
      if (how === 'behind') return ok({ branch, standsElsewhere: { ref: keptAs } });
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
        if (!checkRun(run).ok) return ok({});
        // Look for the folder first: one that is not there needs nothing saved, so a lead that cannot be reached any more
        // (archived) is no reason to say a folder that does not exist stays.
        const dir = folderOf(run);
        const there = dir.ok && (await host.worktrees().lstat(dir.value)) !== undefined;
        const at = reach(run);
        if (!at.ok) return there ? err(at.error) : ok({});
        return await dropFolder(at.value, run);
      } catch (error) {
        return err(`the folder could not be taken away: ${String(error).slice(0, 200)}`);
      }
    },
  };
}
