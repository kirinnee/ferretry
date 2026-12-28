/**
 * Whether a live process of this host runs from beneath a folder: the one question the pinned-program sweep asks before it
 * removes an earlier version folder, because Claude Code starts ITSELF again from its own path while it works (its built-in
 * search, helper processes, a subagent), so a running ferret must never lose the file under it.
 *
 * - The system `ps` is run by ABSOLUTE path (`/bin/ps`, then `/usr/bin/ps`), sealed, through the kernel's spawn; a bare `ps` on
 *   the daemon's `PATH` is never run, because a planted one could say "nobody" about a folder somebody runs from.
 * - A process counts when its executable or any argument of its command line lies beneath `folder/`. That is deliberately wide:
 *   a process that merely names the folder keeps it a little longer, never the other way round.
 * - Only a yes or no leaves this file. A table that cannot be read is `undefined`, which a caller reads as "somebody might".
 */
import type { SpawnPort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';

const PS_TIMEOUT_MS = 10_000;
/** The whole host's command lines: the same room the other readers of the full process table take. */
const PS_MAX_BYTES = 8 * 1024 * 1024;
/** The only places a `ps` is taken from. */
const SYSTEM_PS: readonly string[] = Object.freeze(['/bin/ps', '/usr/bin/ps']);

export interface RunningFromOptions {
  /** The absolute `ps` candidates, in order (default the system's two). A test hands it its own. */
  readonly systemPs?: readonly string[];
}

/** The question, ready to ask: `folder` is the real path of the version folder (a trailing slash is ignored). */
export function runningFrom(
  spawn: Pick<SpawnPort, 'run'>,
  options: RunningFromOptions = {},
): (folder: string) => Promise<boolean | undefined> {
  return async folder => {
    const under = `${folder.replace(/\/+$/u, '')}/`;
    for (const program of options.systemPs ?? SYSTEM_PS) {
      try {
        const result = await spawn.run(program, ['-ww', '-axo', 'args='], {
          sealed: true,
          timeout: milliseconds(PS_TIMEOUT_MS),
          maxBytes: PS_MAX_BYTES,
        });
        // A listing that ran but failed is not tried again elsewhere: it is "cannot say".
        return result.exitCode === 0 ? result.stdout.includes(under) : undefined;
      } catch {
        // this candidate does not exist or cannot start: the next one
      }
    }
    return undefined;
  };
}
