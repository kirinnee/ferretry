/**
 * THE END OF A FERRET'S OWN FOLDER for things thrown away (`<agent home>/tmp`, its `TMPDIR`). It stays for seven days after the ferret has
 * stopped, so a ferret that is started again soon finds its things; then what lies in it goes, and with a deleted ferret it goes at the next
 * look. NEVER of one that runs, waits, or that nobody can name: in doubt it stays. The rest of the home (its sessions) is not touched.
 * Pure: the ports look and remove.
 */
import type { FerretId } from '@ferretry/kernel/contract';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';

/** How long after its end a ferret's own folder stays: as long as Ferrets keeps the other folders of an ended ferret. */
export const OWN_SCRATCH_KEEP_MS = 7 * 24 * 60 * 60_000;

/** What is known of a ferret: deleted, stopped since a moment, or anything else. */
export type FerretEnd = 'deleted' | { readonly stoppedAtMs: number } | undefined;

export interface ScratchSweepPorts {
  /** The ferrets that have a home here, by id. */
  readonly homes: () => Promise<readonly string[]>;
  /** Whether there is anything in that ferret's folder. */
  readonly holds: (ferret: string) => Promise<boolean>;
  readonly endOf: (ferret: string) => Promise<FerretEnd>;
  /** Empties that ferret's folder; `false` when it could not. */
  readonly clear: (ferret: string) => Promise<boolean>;
  readonly nowMs: () => number;
}

const isOver = (end: FerretEnd, nowMs: number): boolean =>
  end === 'deleted' || (end !== undefined && nowMs - end.stoppedAtMs > OWN_SCRATCH_KEEP_MS);

/** One pass; the number of folders that were emptied. */
export async function sweepOwnScratch(ports: ScratchSweepPorts): Promise<number> {
  let cleared = 0;
  for (const ferret of await ports.homes()) {
    if (!(await ports.holds(ferret))) continue;
    if (!isOver(await ports.endOf(ferret), ports.nowMs())) continue;
    // Asked again right before: a start may have come between the first look and here.
    if (!isOver(await ports.endOf(ferret), ports.nowMs())) continue;
    if (await ports.clear(ferret)) cleared += 1;
  }
  return cleared;
}

/** What Ferrets says of a ferret, as the end this sweep goes by. */
export async function ferretEnd(
  ferret: FerretId,
  ferrets: Pick<FerretsApi, 'get' | 'purgeDone'> | undefined,
): Promise<FerretEnd> {
  if ((await ferrets?.purgeDone?.(ferret)) === true) return 'deleted';
  const seen = await ferrets?.get(ferret);
  if (seen?.state !== 'stopped') return undefined;
  const stoppedAtMs = Date.parse(seen.stateAt);
  return Number.isNaN(stoppedAtMs) ? undefined : { stoppedAtMs };
}
