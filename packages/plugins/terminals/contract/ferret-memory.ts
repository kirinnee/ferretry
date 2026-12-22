/**
 * What the ferret-limits watcher already keeps of each running ferret's memory, handed out by Terminals and read nowhere
 * else (docs/ferret-limits.md). Names and numbers only: no command, path or process name ever part of it.
 */
export interface FerretMemoryRow {
  readonly ferret: string;
  /** The memory the kernel counted for the ferret at the last look; `null` when that look could not read it (never 0). */
  readonly bytes: number | null;
  /** Its own cap: the soft one when it has one, else the hard one; `null` when it has none or it was not read. */
  readonly capBytes: number | null;
  /** The kernel slowed it for memory in the last minute and a half. */
  readonly slowed: boolean;
}

export type FerretMemoryUnknown = 'limits-off' | 'macos' | 'no-cgroups' | 'not-yet';

export type FerretMemoryView =
  | {
      readonly known: true;
      /** When the look was made (ISO). The watcher looks every 30 seconds. */
      readonly at: string;
      readonly rows: readonly FerretMemoryRow[];
      /** Ferrets that had a process stopped for too much memory, with when, oldest first; at most the last 20. */
      readonly stopped: readonly { readonly ferret: string; readonly at: string }[];
    }
  | { readonly known: false; readonly why: FerretMemoryUnknown };
