/**
 * Turning resolved limits into the property values the host manager takes.
 *
 * ONE OWNER FOR THE FORMAT. Every value written to a unit, every value a fixture shows and every value
 * the status prints comes from here. systemd takes a decimal byte string (or `infinity`) for memory, a
 * plain integer for weights and task counts, and a percentage string for `CPUQuota`.
 *
 * `CPUQuota` is a share of the WHOLE machine (`cpuPercent: 50` on 8 CPUs is `CPUQuota=400%`), the only
 * reading under which a fleet quota and a per-ferret quota compose.
 *
 * Pure: no IO, no clock, no globals.
 */
import type { Cap, ResolvedFerretLimits, ResolvedFleetLimits, VoiceLimits } from '../protocol/limits.ts';
import type { CgroupHostFacts } from './ports.ts';

const value = (cap: Cap): string => (cap === null ? 'infinity' : String(Math.max(1, Math.floor(cap))));

function quota(percent: number | null, cpus: number): string {
  return percent === null ? '' : `${Math.max(1, Math.round((percent / 100) * cpus * 100))}%`;
}

/**
 * The properties on `<product>_fleet.slice`. `CPUQuota=` is written EMPTY when there is no quota, so
 * removing a quota from `limits.yaml` actually removes it from a slice an earlier daemon configured.
 */
export function fleetSliceProperties(
  limits: ResolvedFleetLimits,
  host: CgroupHostFacts,
  /** `false`: the hard edge in force is not touched ({@link hardEdgeWaits}). */
  hardEdge = true,
): readonly string[] {
  return [
    `CPUWeight=${limits.cpuWeight}`,
    `CPUQuota=${quota(limits.cpuPercent, host.cpus)}`,
    `MemoryHigh=${value(limits.memoryHigh)}`,
    ...(hardEdge ? [`MemoryMax=${value(limits.memoryMax)}`] : []),
    `MemorySwapMax=${limits.swapMax === null ? 'infinity' : String(Math.max(0, Math.floor(limits.swapMax)))}`,
    `TasksMax=${value(limits.tasksMax)}`,
  ];
}

/** The properties on the voice slice: a hard memory edge and no swap (swapped-out speech stutters), a processor cap, no soft edge. */
export function voiceSliceProperties(limits: VoiceLimits): readonly string[] {
  return [
    `CPUWeight=${limits.cpuWeight}`,
    `CPUQuota=${limits.cpus * 100}%`,
    `MemoryMax=${value(limits.memoryMaxBytes)}`,
    'MemorySwapMax=0',
    `TasksMax=${limits.tasksMax}`,
  ];
}

/** What the fleet holds now and the hard edge it was last given (`null`: none). */
export interface FleetUse {
  readonly currentBytes: number;
  readonly maxBytes: number | null;
}

/**
 * AN EDGE IS NEVER LOWERED UNDER USE. Writing `MemoryMax` below what the fleet holds makes the kernel end ferrets at once. So while the
 * use is at or above a lower hard edge the one in force stays (the soft edge is written at once and brings the use down), and the next
 * launch asks again. It does not ask who wrote the lower edge: one the owner writes waits the same way.
 *
 * `undefined`: no slice yet, so nothing runs in it. `'unreadable'`: it is there and does not say what it holds; then the edge waits too,
 * for in doubt no ferret is ended.
 */
export function hardEdgeWaits(limits: ResolvedFleetLimits, use: FleetUse | 'unreadable' | undefined): boolean {
  if (use === undefined) return false;
  if (use === 'unreadable') return true;
  if (limits.memoryMax === null || use.currentBytes < limits.memoryMax) return false;
  return use.maxBytes === null || use.maxBytes > limits.memoryMax;
}

/** The properties on one ferret's slice. A person's own ferret gets the heavier CPU weight. */
export function ferretScopeProperties(
  limits: ResolvedFerretLimits,
  host: CgroupHostFacts,
  interactive: boolean,
): readonly string[] {
  return [
    `CPUWeight=${interactive ? limits.interactiveCpuWeight : limits.cpuWeight}`,
    `CPUQuota=${quota(limits.cpuPercent, host.cpus)}`,
    `MemoryHigh=${value(limits.memoryHigh)}`,
    `MemoryMax=${value(limits.memoryMax)}`,
    `TasksMax=${value(limits.tasksMax)}`,
  ];
}
