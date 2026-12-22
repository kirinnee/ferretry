import type { FerretMemoryView } from '../../../contract/ferret-memory.ts';
import type { FleetMemoryWatcher } from './watch.ts';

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
}): FerretMemoryView {
  if (!input.enabled) return { known: false, why: 'limits-off' };
  if (input.platform === 'darwin') return { known: false, why: 'macos' };
  if (input.platform !== 'linux' || !input.unifiedHierarchy) return { known: false, why: 'no-cgroups' };
  return input.kept === undefined ? { known: false, why: 'not-yet' } : { known: true, ...input.kept };
}
