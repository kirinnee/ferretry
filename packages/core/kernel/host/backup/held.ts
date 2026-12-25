/**
 * Whether another program has one of the home's databases open — asked again for a few seconds before it counts. The
 * unit stops only the daemon (`KillMode=process`), so a worker child of the old one can outlive it by a moment.
 */
import type { CopyDisk, HeldFile } from './disk.ts';

const HELD_WAIT_MS = 10_000;
const HELD_POLL_MS = 500;

const realSleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/** What the wait found: the first file still held (or none), and whether it had to wait at all. */
export interface HeldOutcome {
  readonly held: HeldFile | undefined;
  /** True when somebody held a file at the first look: what the home holds may have changed since it was listed. */
  readonly waited: boolean;
}

export async function stillHeld(
  disk: CopyDisk,
  paths: readonly string[],
  sleep: (ms: number) => Promise<void> = realSleep,
): Promise<HeldOutcome> {
  let held = await disk.heldOpen(paths);
  const waited = held !== undefined && held.length > 0;
  for (let spent = 0; held !== undefined && held.length > 0 && spent < HELD_WAIT_MS; spent += HELD_POLL_MS) {
    await sleep(HELD_POLL_MS);
    held = await disk.heldOpen(paths);
  }
  return { held: held?.[0], waited };
}
