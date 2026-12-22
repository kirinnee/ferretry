import type { MachineHealth, MachinePressure } from '@ferretry/kernel/contract';
import { HISTORY_ROWS, type SystemView } from '../../../contract/index.ts';

/** One row every 30 seconds, 120 rows: the last hour, held in the daemon's memory and gone at a restart. */
export const HISTORY_EVERY_MS = 30_000;

type Row = SystemView['history'][number];

const share = (part: number | undefined, whole: number | undefined): number | null =>
  part === undefined || whole === undefined || !(whole > 0) || !(part >= 0) || part > whole ? null : part / whole;

/**
 * The last hour of three readings the daemon already takes, kept in a ring. Nothing is written anywhere: no file, no database. A
 * reading that was not there is `null` in its row, never 0.
 */
export class SystemHistory {
  readonly #rows: Row[] = [];

  /** Keeps one row of what the kernel and the disk said at `atMs`; the oldest row goes when the ring is full. */
  record(atMs: number, pressure: MachinePressure | undefined, health: MachineHealth | undefined): void {
    const load = pressure?.loadPerCpu;
    const ratio = pressure?.freeMemoryRatio;
    this.#rows.push({
      at: new Date(atMs).toISOString(),
      load: load !== undefined && Number.isFinite(load) && load >= 0 ? load : null,
      memoryFree: ratio !== undefined && Number.isFinite(ratio) && ratio >= 0 && ratio <= 1 ? ratio : null,
      diskFree: share(health?.disk?.freeBytes, health?.disk?.totalBytes),
    });
    if (this.#rows.length > HISTORY_ROWS) this.#rows.shift();
  }

  rows(): readonly Row[] {
    return [...this.#rows];
  }
}
