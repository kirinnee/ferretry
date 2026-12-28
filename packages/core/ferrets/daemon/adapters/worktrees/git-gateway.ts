import type { GitReadMetadata } from '@ferretry/kernel/contract';
import type { GitRunner, GitWorkingDirectory, WorktreeClock, WorktreeFileSystem } from '../../lib/worktrees/ports.ts';
import { parseWorktreeList, parseWorktreeStatus } from '../../lib/worktrees/parser.ts';
import type {
  GitCheckoutSnapshot,
  WorktreeDivergence,
  WorktreeListEntry,
  WorktreePushState,
  WorktreeStatusSummary,
} from '../../lib/worktrees/types.ts';
import { decodeGitOutput, requireGitExit, stripFinalLineFeed } from '../git/result.ts';
import { WorktreeError } from '../../lib/worktrees/errors.ts';
import { valuableIgnoredName } from '../../lib/worktrees/trash-policy.ts';

async function runGit(
  runner: GitRunner,
  cwd: GitWorkingDirectory,
  args: readonly string[],
  action: string,
  acceptedExitCodes: readonly number[] = [0],
  options: { readonly timeoutMs?: number; readonly maxStdoutBytes?: number } = {},
) {
  const execution = await runner.run({ cwd, args, ...options });
  return requireGitExit(action, execution, acceptedExitCodes);
}

async function canonicalRecord(
  fileSystem: WorktreeFileSystem,
  records: readonly WorktreeListEntry[],
  checkoutRoot: string,
): Promise<WorktreeListEntry | undefined> {
  const expected = await fileSystem.realPath(checkoutRoot);
  for (const record of records) {
    try {
      if ((await fileSystem.realPath(record.path)) === expected) return record;
    } catch {
      // A sibling this daemon cannot resolve (deleted by hand, or outside every root it may reach: a hand-made worktree in
      // another folder) is not the checkout being looked for, and must not make every other row unreadable.
    }
  }
  return undefined;
}

export class GitWorktreeGateway {
  constructor(
    private readonly runner: GitRunner,
    private readonly fileSystem: WorktreeFileSystem,
    private readonly clock: WorktreeClock,
  ) {}

  /** Reads a retained checkout through its separately held, recorded metadata even after .git was unlinked. */
  withMetadata(gitDirectory: string, metadata: GitReadMetadata): GitWorktreeGateway {
    return new GitWorktreeGateway(
      {
        run: invocation =>
          this.runner.run({
            ...invocation,
            gitMetadata: metadata,
            args: ['--git-dir=' + gitDirectory, '--work-tree=.', ...invocation.args],
          }),
      },
      this.fileSystem,
      this.clock,
    );
  }

  async list(cwd: string): Promise<readonly WorktreeListEntry[]> {
    const execution = await runGit(this.runner, cwd, ['worktree', 'list', '--porcelain', '-z'], 'git worktree list');
    if (execution.stdoutTruncated) {
      throw new WorktreeError('verification_failed', 'git worktree list output was truncated');
    }
    return parseWorktreeList(decodeGitOutput(execution));
  }

  async head(cwd: GitWorkingDirectory): Promise<string> {
    return stripFinalLineFeed(
      decodeGitOutput(await runGit(this.runner, cwd, ['rev-parse', '--verify', 'HEAD'], 'git head')),
    );
  }

  async attachedBranch(cwd: GitWorkingDirectory): Promise<string | undefined> {
    const result = await runGit(this.runner, cwd, ['symbolic-ref', '--quiet', 'HEAD'], 'git attached branch', [0, 1]);
    if (result.stdoutTruncated) throw new WorktreeError('verification_failed', 'Git branch output was truncated');
    return result.exitCode === 0 ? stripFinalLineFeed(decodeGitOutput(result)) : undefined;
  }

  /**
   * The checkout's root, its Git directory and the repository's common one, or `undefined` outside a work tree. ONE Git child answers
   * all of it: a page of a hundred repositories asks this of every checkout, and each child costs a second one for the kernel's check.
   */
  async #folders(cwd: string): Promise<readonly [string, string, string] | undefined> {
    const asked = await this.runner.run({
      cwd,
      args: [
        'rev-parse',
        '--path-format=absolute',
        '--is-inside-work-tree',
        '--show-toplevel',
        '--absolute-git-dir',
        '--git-common-dir',
      ],
    });
    const [inside, root, gitDir, commonDir, ...more] = stripFinalLineFeed(decodeGitOutput(asked)).split('\n');
    if (asked.exitCode !== 0) {
      // Git says `false` in a bare repository or inside `.git`, and only then fails to name a root.
      if (!asked.timedOut && (inside === 'false' || asked.stderr.includes('not a git repository'))) return undefined;
      requireGitExit('git rev-parse', asked);
    }
    if (inside !== 'true') return undefined;
    if (root !== undefined && gitDir !== undefined && commonDir !== undefined && more.length === 0)
      return [root, gitDir, commonDir];
    // A folder whose NAME holds a line feed cannot be told apart in one answer: each is asked for alone.
    const one = async (action: string, ...question: readonly string[]): Promise<string> =>
      stripFinalLineFeed(decodeGitOutput(await runGit(this.runner, cwd, ['rev-parse', ...question], action)));
    return [
      await one('git repository root', '--path-format=absolute', '--show-toplevel'),
      await one('git directory', '--absolute-git-dir'),
      await one('git common directory', '--path-format=absolute', '--git-common-dir'),
    ];
  }

  async inspect(cwd: string): Promise<GitCheckoutSnapshot> {
    const observedAt = this.clock.nowIso();
    if ((await this.fileSystem.type(cwd)) === 'missing') return { repo: false, kind: 'missing', observedAt };
    const canonicalCwd = await this.fileSystem.realPath(cwd);
    const folders = await this.#folders(canonicalCwd);
    if (folders === undefined) return { repo: false, kind: 'not_git', observedAt };
    const [worktreeRoot, gitDir, commonDir] = await Promise.all(
      folders.map(async folder => await this.fileSystem.realPath(folder)) as [
        Promise<string>,
        Promise<string>,
        Promise<string>,
      ],
    );
    const records = await this.list(canonicalCwd);
    const current = await canonicalRecord(this.fileSystem, records, worktreeRoot);
    if (current === undefined) {
      throw new WorktreeError('verification_failed', 'Git did not list the current checkout');
    }
    const main = records[0];
    const repositoryRoot = main === undefined ? worktreeRoot : await this.fileSystem.realPath(main.path);
    return {
      repo: true,
      kind: gitDir === commonDir ? 'main_checkout' : 'linked_worktree',
      worktreeRoot,
      repositoryRoot,
      gitDir,
      commonDir,
      branch: current.branch,
      detached: current.detached || current.branch === undefined,
      head: current.head,
      locked: current.locked,
      prunable: current.prunable,
      observedAt,
    };
  }

  async validateBranch(cwd: string, requested: string): Promise<string> {
    const branch = requested.trim();
    if (branch.length === 0 || branch.startsWith('-') || branch.includes('\0')) {
      throw new WorktreeError('invalid_branch', `invalid branch ${JSON.stringify(requested)}`);
    }
    const execution = await this.runner.run({ cwd, args: ['check-ref-format', '--branch', branch] });
    if (execution.timedOut || execution.exitCode !== 0) {
      throw new WorktreeError(
        'invalid_branch',
        `invalid branch ${JSON.stringify(requested)}: ${execution.stderr.trim() || `exit ${execution.exitCode}`}`,
      );
    }
    const normalized = stripFinalLineFeed(decodeGitOutput(execution));
    if (normalized !== branch) {
      throw new WorktreeError('invalid_branch', `branch ${JSON.stringify(requested)} is not literal`);
    }
    return branch;
  }

  async localBranchExists(cwd: GitWorkingDirectory, branch: string): Promise<boolean> {
    const execution = await this.runner.run({
      cwd,
      args: ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`],
    });
    if (!execution.timedOut && execution.exitCode === 1) return false;
    requireGitExit('git show-ref', execution);
    return true;
  }

  async remoteBranchCandidates(cwd: string, branch: string): Promise<readonly string[]> {
    const execution = await runGit(
      this.runner,
      cwd,
      ['for-each-ref', '--format=%(refname)', 'refs/remotes'],
      'git remote branch list',
    );
    return decodeGitOutput(execution)
      .split('\n')
      .map(ref => ref.trim())
      .filter(ref => ref.length > 0 && !ref.endsWith('/HEAD'))
      .filter(ref => ref.replace(/^refs\/remotes\/[^/]+\//, '') === branch);
  }

  async resolveCommit(cwd: string, reference: string): Promise<string> {
    const execution = await runGit(
      this.runner,
      cwd,
      ['rev-parse', '--verify', '--end-of-options', `${reference}^{commit}`],
      'git commit resolution',
    );
    const oid = stripFinalLineFeed(decodeGitOutput(execution));
    if (!/^[0-9a-fA-F]{40,64}$/.test(oid)) {
      throw new WorktreeError('verification_failed', 'Git returned an invalid commit identifier');
    }
    return oid;
  }

  /**
   * Refuses a checkout that could run a configured filter during `worktree add`.
   *
   * IT MUST READ THE CONFIGURATION THE MUTATION WILL HONOUR, not a narrower one. This used to ask
   * `--local --no-includes`, and both halves of that were wrong: `include.path` and `includeIf`
   * directives are followed by the checkout, and a per-worktree `config.worktree` is another file
   * `--local` never opens. A filter reached through either would have executed with the daemon's
   * privileges while this gate reported the repository clean — a gate that reads a different file
   * than the operation it guards is not a gate.
   *
   * The listing is the full effective set precisely because the runner has already neutralized what
   * this must not consider: `GIT_CONFIG_GLOBAL=/dev/null` and `GIT_CONFIG_NOSYSTEM=1` mean "every
   * scope" is exactly the repository's own configuration and whatever it includes.
   */
  async assertCheckoutFiltersSafe(cwd: GitWorkingDirectory, readsWorkingTree = false): Promise<void> {
    const execution = await this.runner.run({
      cwd,
      args: ['config', '--list', '--includes', '--name-only', '-z'],
    });
    if (!execution.timedOut && execution.exitCode === 1) return;
    requireGitExit('git filter inspection', execution);
    const program = readsWorkingTree ? /^filter\..*\.(clean|smudge|process)$/iu : /^filter\..*\.(smudge|process)$/iu;
    const names = decodeGitOutput(execution)
      .split('\0')
      .filter(value => program.test(value));
    if (execution.stdoutTruncated || execution.stderrTruncated) {
      throw new WorktreeError('verification_failed', 'Git filter configuration could not be fully read');
    }
    if (names.length > 0) {
      throw new WorktreeError(
        'unsafe_checkout_filter',
        `refusing a checkout that could execute configured filters: ${names.join(', ')}`,
      );
    }
  }

  async add(
    cwd: GitWorkingDirectory,
    destination: string,
    branch: string,
    startOid: string,
    branchPreexisted: boolean,
    trackingRef: string | undefined,
    timeoutMs: number,
  ): Promise<void> {
    const args = branchPreexisted
      ? ['worktree', 'add', '--', destination, branch]
      : trackingRef === undefined
        ? ['worktree', 'add', '-b', branch, '--', destination, startOid]
        : ['worktree', 'add', '--track', '-b', branch, '--', destination, trackingRef];
    await runGit(this.runner, cwd, args, 'git worktree add', [0], { timeoutMs });
  }

  async status(cwd: GitWorkingDirectory, automaticTrash = false, allowMissing = false): Promise<WorktreeStatusSummary> {
    await this.assertCheckoutFiltersSafe(cwd, true);
    if (automaticTrash) {
      const flags = await runGit(this.runner, cwd, ['ls-files', '-v', '-z'], 'git hidden index flags');
      if (flags.stdoutTruncated || flags.stderrTruncated || /(?:^|\0)[a-zS] /u.test(decodeGitOutput(flags)))
        throw new WorktreeError('unsafe_remove', 'kept: index flags hide files (assume-unchanged or skip-worktree)');
    }
    // A populated gitlink is refused here AND status never recurses (--ignore-submodules=all): a submodule's own
    // config and metadata have not passed this repository's guard.
    const index = await runGit(this.runner, cwd, ['ls-files', '--stage', '-z'], 'git submodule inspection');
    if (index.stdoutTruncated || /(?:^|\0)160000 /u.test(decodeGitOutput(index))) {
      throw new WorktreeError('verification_failed', 'submodule filter safety could not be established');
    }
    const execution = await runGit(
      this.runner,
      cwd,
      ['status', '--porcelain=v2', '-z', '--untracked-files=all', '--ignored=matching', '--ignore-submodules=all'],
      'git status',
    );
    const raw = decodeGitOutput(execution);
    // A deletion already begun may have unlinked tracked files, never staged a change or added work.
    const observed = allowMissing
      ? raw
          .split('\0')
          .filter(row => !row.startsWith('1 .D N... '))
          .join('\0')
      : raw;
    const status = parseWorktreeStatus(observed, execution.stdoutTruncated);
    if (!automaticTrash) return status;
    const metadata = await runGit(
      this.runner,
      cwd,
      ['rev-parse', '--path-format=absolute', '--absolute-git-dir', '--git-common-dir'],
      'git trash metadata',
    );
    const directories = stripFinalLineFeed(decodeGitOutput(metadata)).split('\n');
    if (metadata.stdoutTruncated || directories.length !== 2 || directories.some(dir => !dir.startsWith('/')))
      throw new WorktreeError('unsafe_remove', 'Git metadata could not be read');
    for (const dir of new Set(directories)) {
      for (const name of [
        'index.lock',
        'HEAD.lock',
        'config.lock',
        'packed-refs.lock',
        'shallow.lock',
        'MERGE_HEAD',
        'CHERRY_PICK_HEAD',
        'REVERT_HEAD',
        'BISECT_START',
        'rebase-merge',
        'rebase-apply',
        'sequencer',
      ]) {
        if ((await this.fileSystem.type(`${dir}/${name}`)) !== 'missing')
          throw new WorktreeError('unsafe_remove', `kept: Git operation or lock ${name}`);
      }
    }
    if (execution.stdoutTruncated) throw new WorktreeError('unsafe_remove', 'ignored-file listing is too long');
    const valuable = valuableIgnoredName(raw);
    if (valuable !== undefined) throw new WorktreeError('unsafe_remove', `kept: ignored entry ${valuable}`);
    return { ...status, ignored: false };
  }

  async lockForTrash(cwd: GitWorkingDirectory, target: string, reason: string): Promise<void> {
    await runGit(this.runner, cwd, ['worktree', 'lock', '--reason', reason, '--', target], 'git worktree lock');
  }

  async pushState(cwd: string, branch: string): Promise<WorktreePushState> {
    const upstreamResult = await runGit(
      this.runner,
      cwd,
      ['for-each-ref', '--format=%(upstream)', `refs/heads/${branch}`],
      'git branch upstream',
    );
    const upstream = stripFinalLineFeed(decodeGitOutput(upstreamResult));
    if (upstream.startsWith('refs/remotes/')) {
      const aheadResult = await runGit(
        this.runner,
        cwd,
        ['rev-list', '--count', `${upstream}..HEAD`],
        'git ahead count',
      );
      const count = Number(stripFinalLineFeed(decodeGitOutput(aheadResult)));
      if (!Number.isSafeInteger(count) || count < 0) {
        return { kind: 'unknown', reason: 'Git returned an invalid ahead count' };
      }
      return count === 0
        ? { kind: 'pushed', upstream }
        : {
            kind: 'unpushed',
            upstream,
            reason: `${count} commit${count === 1 ? '' : 's'} ahead of ${upstream}`,
          };
    }

    const containingResult = await runGit(
      this.runner,
      cwd,
      ['for-each-ref', '--contains=HEAD', '--format=%(refname)', 'refs/remotes'],
      'git remote containment',
    );
    const containing = decodeGitOutput(containingResult)
      .split('\n')
      .filter(ref => ref.trim().length > 0);
    return containing.length > 0
      ? { kind: 'pushed' }
      : { kind: 'unpushed', reason: 'HEAD is not contained in a fetched remote-tracking ref' };
  }

  /**
   * How far the branch has diverged from its upstream, or nothing when Git would not say.
   *
   * `--left-right --count A...B` prints the two counts Git itself computed, so "behind" is not
   * derived from "ahead" by arithmetic this side could get backwards. An answer that is not two
   * safe non-negative integers is NO answer: reporting a zero the repository did not state would
   * make a diverged branch read as up to date.
   */
  async divergence(cwd: string, upstream: string): Promise<WorktreeDivergence | undefined> {
    const execution = await this.runner.run({
      cwd,
      args: ['rev-list', '--left-right', '--count', '--end-of-options', `${upstream}...HEAD`],
    });
    if (execution.timedOut || execution.exitCode !== 0) return undefined;
    const counts = stripFinalLineFeed(decodeGitOutput(execution)).split(/\s+/u).map(Number);
    const [behind, ahead] = counts;
    if (counts.length !== 2 || behind === undefined || ahead === undefined) return undefined;
    if (!Number.isSafeInteger(behind) || !Number.isSafeInteger(ahead) || behind < 0 || ahead < 0) return undefined;
    return { ahead, behind };
  }

  /**
   * The repository's default branch as LOCAL data knows it, or nothing.
   *
   * `refs/remotes/origin/HEAD` is a local symbolic ref; reading it fetches nothing and contacts
   * nobody. A repository that never had it set — a fresh `git init`, or a clone made with
   * `--no-checkout` — has no default branch this side may invent, and says so.
   */
  async defaultBranch(cwd: string): Promise<string | undefined> {
    const execution = await this.runner.run({
      cwd,
      args: ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'],
    });
    if (execution.timedOut || execution.exitCode !== 0) return undefined;
    const reference = stripFinalLineFeed(decodeGitOutput(execution));
    return reference.length === 0 ? undefined : reference;
  }

  /**
   * Whether the branch is already contained in its integration target.
   *
   * THREE ANSWERS, NOT TWO. Yes, no, and "Git could not tell me" — and the third is why this returns
   * an optional rather than a boolean. A missing target read as "integrated" would delete unmerged
   * work; read as "not integrated" it merely demands an explicit confirmation, which is the
   * direction a caller can recover from.
   */
  async isIntegrated(cwd: string, branch: string, target: string): Promise<boolean | undefined> {
    const execution = await this.runner.run({
      cwd,
      args: ['merge-base', '--is-ancestor', '--end-of-options', `refs/heads/${branch}`, target],
    });
    if (execution.timedOut) return undefined;
    if (execution.exitCode === 0) return true;
    return execution.exitCode === 1 ? false : undefined;
  }

  /**
   * Deletes a branch through the repository's own Git directory.
   *
   * `force` is `git branch -D`, and it is reached only after the branch-deletion policy has already
   * accepted an explicit confirmation for every reason deletion would lose work. Git's own `-d`
   * refusal is a second opinion this side keeps rather than routes around.
   * A proved head instead requires a direct ref and an atomic comparison; never follow a symbolic ref to another branch.
   */
  async deleteBranch(cwd: GitWorkingDirectory, branch: string, force: boolean, expectedHead?: string): Promise<void> {
    if (expectedHead !== undefined) {
      const reference = await runGit(
        this.runner,
        cwd,
        ['symbolic-ref', '--quiet', `refs/heads/${branch}`],
        'git branch reference inspection',
        [0, 1],
      );
      if (reference.exitCode === 0)
        throw new WorktreeError('verification_failed', 'the reviewed branch became symbolic; keeping it');
    }
    await runGit(
      this.runner,
      cwd,
      expectedHead === undefined
        ? ['branch', force ? '-D' : '-d', '--', branch]
        : ['update-ref', '--no-deref', '-d', `refs/heads/${branch}`, expectedHead],
      'git branch delete',
    );
  }
}
