/**
 * What the ferret-limits watcher already keeps of each running ferret's memory, handed out by Terminals and read nowhere
 * else (docs/ferret-limits.md). Names and numbers only: no command, path or process name ever part of it.
 */
export interface FerretMemoryRow {
  readonly ferret: string;
  /** The memory the kernel counted for the ferret at the last look; `null` when that look could not read it (never 0). */
  readonly bytes: number | null;
  /**
   * Its own cap: the soft one when it has one, else the hard one. `null`: the kernel reports no limit at all. Absent: the cap
   * could not be read, which is not the same as "no limit".
   */
  readonly capBytes?: number | null;
  /** The kernel slowed it for memory in the last minute and a half. */
  readonly slowed: boolean;
}

export type FerretMemoryUnknown = 'limits-off' | 'macos' | 'no-cgroups' | 'not-yet' | 'no-look';

export type FerretMemoryView =
  | {
      readonly known: true;
      /** When the look was made (ISO). The watcher looks every 30 seconds. */
      readonly at: string;
      readonly rows: readonly FerretMemoryRow[];
      /** The ferrets TOGETHER went past the fleet's soft memory limit and are all being slowed, whoever holds the memory. */
      readonly fleetSlowed: boolean;
      /**
       * Ferrets that had a PROCESS stopped for too much memory (the ferret itself may still run), oldest first; at most the
       * last 20 since this daemon started.
       */
      readonly stopped: readonly { readonly ferret: string; readonly at: string }[];
    }
  | {
      readonly known: false;
      readonly why: FerretMemoryUnknown;
      /** For `no-look` after an older look: when the watcher last looked (ISO). */
      readonly lastLookAt?: string;
    };
