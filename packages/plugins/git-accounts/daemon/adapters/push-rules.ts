/** The person's own `url.<base>.insteadOf`, `pushInsteadOf` and `protocol.<name>.allow` settings, read by Git itself (it knows every file and include they stand in). */
import type { SpawnPort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { PersonGit, PushRule } from '../lib/closed-pushes.ts';
import type { TrustedLaunch } from '../lib/program-locator.ts';

/** Throws when Git could not read them: then nobody knows how an address is written here. */
export function personGit(
  spawn: Pick<SpawnPort, 'run'>,
  git: () => Promise<TrustedLaunch>,
  home: () => string,
): () => Promise<PersonGit> {
  return async () => {
    const program = await git();
    // From `/`, so no repository's own settings are among them.
    const answer = await spawn.run(
      program.program,
      [
        '-C',
        '/',
        'config',
        '--includes',
        '-z',
        '--get-regexp',
        '^(url\\..*\\.(push)?insteadof|protocol\\.(.*\\.)?allow)$',
      ],
      {
        sealed: true,
        env: { PATH: program.path, HOME: home(), GIT_TERMINAL_PROMPT: '0' },
        timeout: milliseconds(5_000),
      },
    );
    // Git ends with 1 when nothing matches.
    if (answer.exitCode !== 0 && answer.exitCode !== 1) throw new Error('Git settings unreadable');
    const rules: PushRule[] = [];
    const transports = new Map<string, string>();
    for (const entry of answer.stdout.split('\0')) {
      const [key = '', value = ''] = entry.split(/\n(.*)/su, 2);
      if (value === '') continue;
      // `protocol.allow` has no name between its two dots' places: that is the one for all.
      const named = key.slice(key.indexOf('.') + 1, Math.max(key.indexOf('.') + 1, key.lastIndexOf('.')));
      if (key.startsWith('protocol.')) transports.set(named, value);
      else rules.push({ base: named, prefix: value, push: key.endsWith('.pushinsteadof') });
    }
    return { rules, transports };
  };
}
