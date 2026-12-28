import type { KernelPorts } from '@ferretry/kernel/contract';
import { type Duration, milliseconds } from '@ferretry/std';

/** agy's usage answer is a few hundred bytes; anything past this is not it (the run fails, it is never read as whole). */
const MAX_BYTES = 256 * 1024;
/** How long agy may take: its own answer comes in about a second. The host ends the child with SIGKILL when this runs out. */
const TIMEOUT_MS = 15_000;

/**
 * One run of `agy usage --json` with the machine's own sign-in home: the program's output as text, or nothing when it did not finish in
 * time, failed, or printed more than it should. The environment is the host's sealed one plus the two names below, so no other account's
 * credentials in the daemon's environment reach agy. The kernel's own `run` does the waiting: a child that ignores SIGTERM is still ended
 * at the time limit, so a program that hangs never holds a later read.
 */
export function runAgyUsage(
  kernel: Pick<KernelPorts, 'spawn'>,
  home: string,
  /** The time limit; a test with a real child names a short one. */
  limit: Duration = milliseconds(TIMEOUT_MS),
) {
  return async (binary: string): Promise<string | undefined> => {
    const result = await kernel.spawn
      .run(binary, ['usage', '--json'], {
        env: { HOME: home, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
        sealed: true,
        timeout: limit,
        maxBytes: MAX_BYTES,
      })
      .catch(() => undefined);
    return result !== undefined && result.exitCode === 0 ? result.stdout : undefined;
  };
}
