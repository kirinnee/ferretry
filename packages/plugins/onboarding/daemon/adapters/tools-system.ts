/**
 * THE INSTALL JOB OVER THE KERNEL'S SPAWN PORT: what `sudo` and the user id say, and the one child an install press starts.
 * The child is SEALED (it inherits only the nine names a child may), has `LC_ALL=C` and its stdin closed at once. Nothing of a
 * request reaches here: the caller hands in the program and the arguments the fixed recipe table made.
 */
import type { SpawnPort } from '@ferretry/kernel/contract';
import { hours, seconds } from '@ferretry/std';
import type { InstallChild } from '../lib/tools-install.ts';
import type { Privilege } from '../lib/tools-read.ts';

const LOCALE = { LC_ALL: 'C' } as const;

export interface ToolsSystemDeps {
  readonly spawn: Pick<SpawnPort, 'run' | 'start'>;
}

export function toolsSystem(deps: ToolsSystemDeps): {
  readonly privilege: () => Promise<Privilege>;
  readonly start: (program: string, args: readonly string[]) => InstallChild;
} {
  return {
    privilege: async () => {
      try {
        const id = await deps.spawn.run('id', ['-u'], { timeout: seconds(5), sealed: true, env: LOCALE });
        if (id.exitCode === 0 && id.stdout.trim() === '0') return 'root';
        // `-k` ignores any remembered password, `-n` never asks: exit 0 means sudo needs no password at all.
        const sudo = await deps.spawn.run('sudo', ['-n', '-k', 'true'], {
          timeout: seconds(10),
          sealed: true,
          env: LOCALE,
          discardOutput: true,
        });
        return sudo.exitCode === 0 ? 'free' : sudo.exitCode === 1 ? 'asks' : 'unknown';
      } catch {
        return 'unknown';
      }
    },
    // A safety stop after two hours for a package manager that hangs for good; root work that is only slow is never cut earlier.
    start: (program, args) =>
      deps.spawn.start(program, args, { sealed: true, env: LOCALE, stdin: '', timeout: hours(2) }),
  };
}
