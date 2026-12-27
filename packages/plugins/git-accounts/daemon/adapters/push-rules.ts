/** The person's own `url.<base>.insteadOf` and `pushInsteadOf` settings, read by Git itself (it knows every file and include they stand in). */
import type { SpawnPort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { PushRule } from '../lib/closed-pushes.ts';
import type { TrustedLaunch } from '../lib/program-locator.ts';

/** Throws when Git could not read them: then nobody knows how an address is written here. */
export function personPushRules(
  spawn: Pick<SpawnPort, 'run'>,
  git: () => Promise<TrustedLaunch>,
  home: () => string,
): () => Promise<readonly PushRule[]> {
  return async () => {
    const program = await git();
    // From `/`, so no repository's own settings are among them.
    const answer = await spawn.run(
      program.program,
      ['-C', '/', 'config', '--includes', '-z', '--get-regexp', '^url\\..*\\.(push)?insteadof$'],
      {
        sealed: true,
        env: { PATH: program.path, HOME: home(), GIT_TERMINAL_PROMPT: '0' },
        timeout: milliseconds(5_000),
      },
    );
    // Git ends with 1 when nothing matches.
    if (answer.exitCode !== 0 && answer.exitCode !== 1) throw new Error('Git settings unreadable');
    return answer.stdout.split('\0').flatMap(entry => {
      const [key = '', prefix = ''] = entry.split(/\n(.*)/su, 2);
      const push = key.endsWith('.pushinsteadof');
      const base = key.slice('url.'.length, key.lastIndexOf('.'));
      return prefix === '' ? [] : [{ base, prefix, push }];
    });
  };
}
