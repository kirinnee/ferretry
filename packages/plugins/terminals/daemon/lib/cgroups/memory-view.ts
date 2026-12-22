import type { FerretMemoryView } from '../../../contract/ferret-memory.ts';
import type { FleetMemoryWatcher } from './watch.ts';

/** How long a first look is awaited (the watcher looks every 30 seconds) before there being none is itself the answer. */
const LOOK_WAIT_MS = 60_000;
/** How old a look may be and still be handed out: the same two minutes the kernel gives its disk reading. */
const LOOK_FRESH_MS = 120_000;

/**
 * What `TerminalsApi.ferretMemory` answers, from the machine's facts and what the watcher kept. Memory is known only where the
 * kernel counts it per ferret (Linux with cgroup v2) while limits are on and the watcher has looked once; every other case says
 * why it is not known, so a reader never turns "not measured here" into a number.
 */
export function ferretMemoryView(input: {
  readonly enabled: boolean;
  readonly platform: string;
  readonly unifiedHierarchy: boolean;
  readonly kept: ReturnType<FleetMemoryWatcher['memoryNow']>;
  /** How long the watcher has been running; a first look is awaited for a minute, then it is "no look". */
  readonly watchedMs: number;
  /** Now, to tell a look that has gone stale. */
  readonly nowMs: number;
}): FerretMemoryView {
  if (!input.enabled) return { known: false, why: 'limits-off' };
  if (input.platform === 'darwin') return { known: false, why: 'macos' };
  if (input.platform !== 'linux' || !input.unifiedHierarchy) return { known: false, why: 'no-cgroups' };
  // The watcher looks every 30 seconds: a look older than two minutes (as old as the disk reading may be) says nothing about now.
  if (input.kept !== undefined && input.nowMs - Date.parse(input.kept.at) <= LOOK_FRESH_MS)
    return { known: true, ...input.kept };
  if (input.kept !== undefined) return { known: false, why: 'no-look', lastLookAt: input.kept.at };
  return { known: false, why: input.watchedMs < LOOK_WAIT_MS ? 'not-yet' : 'no-look' };
}
