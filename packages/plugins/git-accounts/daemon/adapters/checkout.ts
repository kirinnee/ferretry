/** Read checkout identity without hooks, fsmonitor, a pager or a command that gets a credential. */
import type { SpawnPort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { CommonDirectory } from '../lib/account-for-folder.ts';
import type { TrustedLaunch } from '../lib/program-locator.ts';

export function checkoutCommonDirectory(
  spawn: Pick<SpawnPort, 'run'>,
  git: () => Promise<TrustedLaunch>,
  canonicalDirectory: CommonDirectory,
): CommonDirectory {
  return async folder => {
    try {
      const program = await git();
      const run = (args: readonly string[]) =>
        spawn.run(program.program, ['-c', 'core.fsmonitor=false', '-C', folder, ...args], {
          sealed: true,
          env: {
            PATH: program.path,
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_CONFIG_GLOBAL: '/dev/null',
            GIT_TERMINAL_PROMPT: '0',
          },
          timeout: milliseconds(5_000),
        });
      const answer = await run(['rev-parse', '--path-format=absolute', '--git-common-dir', '--show-toplevel']);
      const paths = answer.stdout.trim().split('\n');
      if (answer.exitCode !== 0 || paths.length !== 2 || !paths.every(path => path.startsWith('/'))) return undefined;
      const common = await canonicalDirectory(paths[0] as string);
      const top = await canonicalDirectory(paths[1] as string);
      if (common === undefined || top === undefined) return undefined;
      // A planted .git file can point at a real repository without being one of its checkouts. Git's inventory must agree.
      const inventory = await run(['worktree', 'list', '--porcelain', '-z']);
      if (inventory.exitCode !== 0) return undefined;
      for (const field of inventory.stdout.split('\0')) {
        if (!field.startsWith('worktree ')) continue;
        const path = await canonicalDirectory(field.slice('worktree '.length));
        if (path === top) return common;
      }
      return undefined;
    } catch {
      return undefined;
    }
  };
}
