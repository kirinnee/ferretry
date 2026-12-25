/**
 * Whether another program has one of the home's databases open — asked again for a few seconds before it counts. The
 * unit stops only the daemon (`KillMode=process`), so a worker child of the old one can outlive it by a moment.
 */
import type { CopyDisk, HeldFile } from './disk.ts';

const HELD_WAIT_MS = 10_000;
const HELD_POLL_MS = 500;

const realSleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/** The first file still held after the wait, or `undefined` (free, or this host cannot tell). */
export async function stillHeld(
  disk: CopyDisk,
  paths: readonly string[],
  sleep: (ms: number) => Promise<void> = realSleep,
): Promise<HeldFile | undefined> {
  let held = await disk.heldOpen(paths);
  for (let waited = 0; held !== undefined && held.length > 0 && waited < HELD_WAIT_MS; waited += HELD_POLL_MS) {
    await sleep(HELD_POLL_MS);
    held = await disk.heldOpen(paths);
  }
  return held?.[0];
}
