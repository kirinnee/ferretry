/**
 * `GitPort` over `git`, in the cutter's OWN worktrees (never a person's):
 *   - `build`:   where trains are merged (`train/<n>` is reset to the base, then one `--no-ff` merge per member);
 *   - `cutter`:  the cutter's own code, fast-forwarded to the base only after a green train lands, so a broken cutter
 *                change cannot run before it is proved.
 * The manifest commit is made with `commit-tree` (plumbing: no hook runs for a commit no person wrote).
 */
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { BuildPlan, BuildResult, GitPort, ReachOf } from '../ports.ts';
import type { Runner } from './runner.ts';

export interface GitPaths {
  readonly build: string;
  readonly cutter: string;
  readonly remote: string;
  readonly base: string;
}

export interface ScopeReader {
  reach(root: string, baseSha: string, headSha: string): Promise<ReachOf>;
  packages(root: string): Promise<readonly string[]>;
}

export class GitAdapter implements GitPort {
  constructor(
    private readonly paths: GitPaths,
    private readonly runner: Runner,
    private readonly scope: ScopeReader,
    private readonly readOnly = false,
  ) {}

  /** The installer reserves linked worktrees with a role marker in their own git dirs. Never reset another checkout. */
  private async validateTrees(): Promise<void> {
    const cutter = realpathSync(this.paths.cutter);
    const build = realpathSync(this.paths.build);
    if (cutter === build) throw new Error('cutter and build must be separate reserved worktrees');
    let common: string | undefined;
    for (const [path, role] of [
      [cutter, 'cutter'],
      [build, 'build'],
    ] as const) {
      const top = realpathSync(await this.git(path, 'rev-parse', '--show-toplevel'));
      const gitDir = await this.git(path, 'rev-parse', '--absolute-git-dir');
      const repo = realpathSync(await this.git(path, 'rev-parse', '--path-format=absolute', '--git-common-dir'));
      if (top !== path || realpathSync(gitDir) === repo || (common !== undefined && repo !== common))
        throw new Error(`${role} is not a linked worktree of the cutter repository`);
      if (readFileSync(join(gitDir, 'fy-train-role'), 'utf8').trim() !== role)
        throw new Error(`${role} worktree is not reserved for the train`);
      common = repo;
    }
    if ((await this.tryGit(cutter, 'symbolic-ref', '-q', 'HEAD')).ok)
      throw new Error('the reserved cutter worktree must be detached');
    if ((await this.git(cutter, 'status', '--porcelain')) !== '')
      throw new Error('the reserved cutter worktree has local edits');
  }

  private async git(cwd: string, ...args: string[]): Promise<string> {
    const result = await this.runner.run(['git', ...args], { cwd });
    if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.trim() || result.stdout.trim()}`);
    return result.stdout.trim();
  }

  private async tryGit(cwd: string, ...args: string[]): Promise<{ ok: boolean; out: string }> {
    const result = await this.runner.run(['git', ...args], { cwd });
    return { ok: result.status === 0, out: (result.stdout || result.stderr).trim() };
  }

  async fetch(): Promise<void> {
    await this.validateTrees();
    await this.git(
      this.paths.build,
      'fetch',
      '--prune',
      this.paths.remote,
      `+refs/heads/${this.paths.base}:refs/remotes/${this.paths.remote}/${this.paths.base}`,
    );
  }

  async baseSha(): Promise<string> {
    return this.git(this.paths.build, 'rev-parse', `${this.paths.remote}/${this.paths.base}`);
  }

  async build(plan: BuildPlan): Promise<BuildResult> {
    await this.validateTrees();
    const cwd = this.paths.build;
    await this.tryGit(cwd, 'merge', '--abort');
    await this.tryGit(cwd, 'cherry-pick', '--abort');
    await this.git(cwd, 'fetch', this.paths.remote, ...plan.members.map(m => m.sha), ...plan.fixes);
    await this.git(cwd, 'switch', '--force-create', `train/${plan.n}`, plan.baseSha);
    await this.git(cwd, 'reset', '--hard', plan.baseSha);
    const merged: { pr: number; mergeSha: string }[] = [];
    const conflicts: { pr: number; files: string[] }[] = [];
    for (const member of plan.members) {
      const result = await this.tryGit(
        cwd,
        'merge',
        '--no-ff',
        '--no-edit',
        '-m',
        `Merge #${member.pr} into train ${plan.n}`,
        member.sha,
      );
      if (result.ok) {
        merged.push({ pr: member.pr, mergeSha: await this.git(cwd, 'rev-parse', 'HEAD') });
        continue;
      }
      const files = (await this.git(cwd, 'diff', '--name-only', '--diff-filter=U'))
        .split('\n')
        .filter(line => line !== '');
      await this.tryGit(cwd, 'merge', '--abort');
      conflicts.push({ pr: member.pr, files });
    }
    const fixConflicts: string[] = [];
    for (const sha of plan.fixes) {
      const result = await this.tryGit(cwd, 'cherry-pick', '--allow-empty', sha);
      if (!result.ok) {
        await this.tryGit(cwd, 'cherry-pick', '--abort');
        fixConflicts.push(sha);
      }
    }
    return { merged, conflicts, fixConflicts };
  }

  async commitManifest(message: string): Promise<string> {
    await this.validateTrees();
    const cwd = this.paths.build;
    const tree = await this.git(cwd, 'rev-parse', 'HEAD^{tree}');
    const parent = await this.git(cwd, 'rev-parse', 'HEAD');
    const commit = await this.git(cwd, 'commit-tree', tree, '-p', parent, '-m', message);
    await this.git(cwd, 'reset', '--hard', commit);
    return commit;
  }

  async publish(branch: string, leaseSha: string | undefined): Promise<void> {
    await this.validateTrees();
    const lease = leaseSha === undefined ? `--force-with-lease=${branch}:` : `--force-with-lease=${branch}:${leaseSha}`;
    await this.git(this.paths.build, 'push', lease, this.paths.remote, `HEAD:refs/heads/${branch}`);
  }

  async buildProbe(plan: BuildPlan & { readonly k: number }): Promise<{ readonly ref: string; readonly sha: string }> {
    await this.validateTrees();
    const cwd = this.paths.build;
    const ref = `train-probe/${plan.n}-${plan.k}`;
    await this.tryGit(cwd, 'merge', '--abort');
    await this.git(cwd, 'fetch', this.paths.remote, ...plan.members.map(m => m.sha));
    await this.git(cwd, 'switch', '--force-create', ref, plan.baseSha);
    await this.git(cwd, 'reset', '--hard', plan.baseSha);
    for (const member of plan.members)
      await this.git(
        cwd,
        'merge',
        '--no-ff',
        '--no-edit',
        '-m',
        `Merge #${member.pr} into probe ${plan.n}-${plan.k}`,
        member.sha,
      );
    const sha = await this.git(cwd, 'rev-parse', 'HEAD');
    await this.git(cwd, 'push', '--force', this.paths.remote, `HEAD:refs/heads/${ref}`);
    return { ref, sha };
  }

  async deleteBranches(refs: readonly string[]): Promise<void> {
    await this.validateTrees();
    for (const ref of refs) await this.tryGit(this.paths.build, 'push', this.paths.remote, '--delete', ref);
  }

  async reachOf(baseSha: string, headSha: string): Promise<ReachOf> {
    if (!this.readOnly) {
      await this.validateTrees();
      await this.git(this.paths.build, 'fetch', this.paths.remote, headSha);
    }
    return this.scope.reach(this.paths.build, baseSha, headSha);
  }

  packages(): Promise<readonly string[]> {
    return this.scope.packages(this.paths.cutter);
  }

  async fixTrailer(sha: string): Promise<readonly number[] | undefined> {
    const message = await this.git(this.paths.build, 'log', '-1', '--format=%B', sha);
    const line = message.split('\n').find(l => /^Train-Fix-For:/iu.test(l));
    if (line === undefined) return undefined;
    const numbers = [...line.matchAll(/#(\d+)/gu)].map(m => Number(m[1]));
    return numbers.length === 0 ? undefined : numbers;
  }

  async fastForwardCutter(): Promise<'moved' | 'unchanged' | 'refused'> {
    await this.validateTrees();
    const cwd = this.paths.cutter;
    await this.git(cwd, 'fetch', this.paths.remote, this.paths.base);
    const before = await this.git(cwd, 'rev-parse', 'HEAD');
    const merged = await this.tryGit(cwd, 'merge', '--ff-only', `${this.paths.remote}/${this.paths.base}`);
    if (!merged.ok) return 'refused';
    return (await this.git(cwd, 'rev-parse', 'HEAD')) === before ? 'unchanged' : 'moved';
  }
}
