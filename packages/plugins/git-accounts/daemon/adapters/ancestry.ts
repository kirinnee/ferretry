/** Whether a push overwrites what the branch holds, read with one git call that runs no hook, no pager and nothing that gets a credential. */
import type { SpawnPort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { TrustedLaunch } from '../lib/program-locator.ts';

const COMMIT = /^[0-9a-f]{40,64}$/u;

/**
 * `true` when the old commit of the push is no ancestor of the new one, and also when that cannot be told (no folder, a commit the
 * folder does not know, a failed call): not knowing counts as overwriting. A new branch (old commit all zeros) overwrites nothing.
 */
export function pushOverwrites(
  spawn: Pick<SpawnPort, 'run'>,
  git: () => Promise<TrustedLaunch>,
  folderOf: (ferret: string) => Promise<string | undefined>,
): (push: { readonly ferret: string; readonly oldSha: string; readonly newSha: string }) => Promise<boolean> {
  return async push => {
    if (/^0+$/u.test(push.oldSha)) return false;
    if (!COMMIT.test(push.oldSha) || !COMMIT.test(push.newSha)) return true;
    try {
      const folder = await folderOf(push.ferret);
      if (folder === undefined) return true;
      const program = await git();
      const done = await spawn.run(
        program.program,
        [
          '-c',
          'core.fsmonitor=false',
          '-C',
          folder,
          'merge-base',
          '--is-ancestor',
          '--end-of-options',
          push.oldSha,
          push.newSha,
        ],
        {
          sealed: true,
          env: {
            PATH: program.path,
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_CONFIG_GLOBAL: '/dev/null',
            GIT_TERMINAL_PROMPT: '0',
          },
          timeout: milliseconds(5_000),
        },
      );
      return done.exitCode !== 0;
    } catch {
      return true;
    }
  };
}
