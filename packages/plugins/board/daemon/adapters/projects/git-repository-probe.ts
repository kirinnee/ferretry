import type { PathsPort, SpawnPort } from '@ferretry/kernel/contract';
import { seconds } from '@ferretry/std';
import { posix } from 'node:path';
import type { RepositoryLocation, RepositoryLocator } from '../../lib/projects/project-adoption.ts';
import type { RepositoryProbe } from '../../lib/projects/ferret-projects.ts';

const GIT = 'git';
const GIT_TIMEOUT = seconds(10);
/**
 * Git's own words for a folder that is in no repository. A work tree whose repository was moved or is not mounted reads
 * `not a git repository: <path>` instead: that folder IS a work tree, only nobody can say of which.
 */
const NO_REPOSITORY = /^fatal: not a git repository \(or any /mu;
/** Git's own words for a folder that is not there, apart from one it may not enter or whose disk does not answer. */
const NO_FOLDER = /^fatal: cannot change to '.*': No such file or directory$/mu;

/**
 * Asks git for the common directory a folder belongs to, so every worktree of one repository agrees. Git is asked
 * for ABSOLUTE, canonical paths (`--path-format=absolute`), so the answer needs no file-system call of ours.
 */
export class GitRepositoryProbe implements RepositoryProbe, RepositoryLocator {
  constructor(private readonly spawn: Pick<SpawnPort, 'run'>) {}

  async commonDirectory(folder: string): Promise<string | null> {
    const lines = await this.revParse(folder, ['--git-common-dir']);
    const [output] = lines ?? [];
    return output === undefined || !posix.isAbsolute(output) ? null : output;
  }

  /**
   * The repository `folder` is in, named by its main working tree: the folder holding the common `.git`, so a
   * linked worktree names the checkout it was made from. A repository whose common directory is not a `.git`
   * folder (a bare one, or `--separate-git-dir`) is named by the working tree `folder` is in.
   */
  async locate(folder: string): Promise<RepositoryLocation | null> {
    const lines = await this.revParse(folder, ['--git-common-dir', '--show-toplevel']);
    const [common, toplevel] = lines ?? [];
    if (common === undefined || toplevel === undefined) return null;
    if (!posix.isAbsolute(common) || !posix.isAbsolute(toplevel)) return null;
    const root = posix.basename(common) === '.git' ? posix.dirname(common) : toplevel;
    return { commonDirectory: common, root };
  }

  /** `git rev-parse`'s answer, one line per question, or `null` when git could not answer. Never rejects. */
  private async revParse(folder: string, questions: readonly string[]): Promise<readonly string[] | null> {
    try {
      const result = await this.spawn.run(GIT, ['-C', folder, 'rev-parse', '--path-format=absolute', ...questions], {
        timeout: GIT_TIMEOUT,
      });
      const output = result.stdout.trim();
      if (result.exitCode !== 0 || output === '') return null;
      return output.split('\n').map(line => line.trim());
    } catch {
      return null;
    }
  }
}

/**
 * The same question for a reader that must be SURE, since rights hang on the answer. `null` (the folder is judged by its path) only
 * where Git says that there is no repository, or where the folder is gone: a look finds nothing there AND Git, asked to go there, says
 * that it does not exist (the look alone cannot tell a folder that is gone from one it may not see). Everything else (Git missing or
 * too slow, no right to enter, a work tree whose repository is not there) is not known, and REJECTS: judged by its path, a work tree
 * of one project inside another one's folder would count as the other's. A work tree that is gone counts by its path all the same.
 */
export class SureRepositoryProbe implements RepositoryProbe {
  constructor(
    private readonly spawn: Pick<SpawnPort, 'run'>,
    private readonly paths: Pick<PathsPort, 'checkDirectory'>,
  ) {}

  async commonDirectory(folder: string): Promise<string | null> {
    const result = await this.spawn.run(
      GIT,
      ['-C', folder, 'rev-parse', '--path-format=absolute', '--git-common-dir'],
      {
        timeout: GIT_TIMEOUT,
        env: { LC_ALL: 'C', LANG: 'C' },
      },
    );
    const output = result.stdout.trim();
    if (result.exitCode === 0 && posix.isAbsolute(output)) return output;
    if (result.exitCode === 128 && NO_REPOSITORY.test(result.stderr)) return null;
    if (result.exitCode === 128 && NO_FOLDER.test(result.stderr) && (await this.nothingAt(folder))) return null;
    throw new Error('Git did not say whether this folder is in a repository');
  }

  private async nothingAt(folder: string): Promise<boolean> {
    const looked = await this.paths.checkDirectory(folder);
    return !looked.ok && looked.error.reason === 'not_a_directory' && looked.error.present !== true;
  }
}
