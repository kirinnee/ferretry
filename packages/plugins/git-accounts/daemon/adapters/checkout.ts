/** Read checkout identity without hooks, fsmonitor, a pager or a command that gets a credential. */
import type { SpawnPort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { CHECKOUT_UNREAD, type CheckoutLook, type CommonDirectory } from '../lib/account-for-folder.ts';
import type { TrustedLaunch } from '../lib/program-locator.ts';

/** Git's own words for a folder that is in no repository, or in one without a work tree. A broken pointer to a repository reads differently. */
const IN_NO_CHECKOUT = /not a git repository \(or any|must be run in a work tree/u;

export function checkoutCommonDirectory(
  spawn: Pick<SpawnPort, 'run'>,
  git: () => Promise<TrustedLaunch>,
  canonicalDirectory: CommonDirectory,
): CheckoutLook {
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
            LC_ALL: 'C',
          },
          timeout: milliseconds(5_000),
        });
      const answer = await run(['rev-parse', '--path-format=absolute', '--git-common-dir', '--show-toplevel']);
      if (answer.exitCode !== 0) return IN_NO_CHECKOUT.test(answer.stderr) ? undefined : CHECKOUT_UNREAD;
      const paths = answer.stdout.trim().split('\n');
      if (paths.length !== 2 || !paths.every(path => path.startsWith('/'))) return undefined;
      const common = await canonicalDirectory(paths[0] as string);
      const top = await canonicalDirectory(paths[1] as string);
      if (common === undefined || top === undefined) return CHECKOUT_UNREAD;
      // A planted .git file can point at a real repository without being one of its checkouts. Git's inventory must agree.
      const inventory = await run(['worktree', 'list', '--porcelain', '-z']);
      if (inventory.exitCode !== 0) return CHECKOUT_UNREAD;
      for (const field of inventory.stdout.split('\0')) {
        if (!field.startsWith('worktree ')) continue;
        const path = await canonicalDirectory(field.slice('worktree '.length));
        if (path === top) return common;
      }
      return undefined;
    } catch {
      return CHECKOUT_UNREAD;
    }
  };
}
