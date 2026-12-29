import {
  BUS_HEARTBEAT_RANGE,
  BUS_LIMITS,
  type BusKindHeartbeat,
  type KindHeartbeat,
  type ProcessKind,
} from '../../../contract/bus/index.ts';

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

/**
 * What the host knows about one KIND of hosted process (docs/process-bus.md rule 7: a kind is an open string the host
 * registers). Every number is labelled where it comes from: M = measured by the S4 spike (a Tail host holding 300
 * ferret-tails), G = a guess to be measured by the first real load.
 */
export interface HostedKind {
  readonly kind: ProcessKind;
  /** The word after `fyd` that starts this kind (`fyd <word>`). */
  readonly word: string;
  /** The slice and scope name stem: the unit is `<product>_<slice>.slice`. */
  readonly slice: string;
  /** `MemoryHigh`: past it the kernel makes the process reclaim and slow down. */
  readonly memoryHighBytes: number;
  /** `MemoryMax`: past it the kernel ends something INSIDE this slice, never the daemon. */
  readonly memoryMaxBytes: number;
  readonly tasksMax: number;
  readonly cpuWeight: number;
  readonly heartbeat: KindHeartbeat;
  /**
   * Concurrency per lane (the engine's `lanes`). The per-caller cap (`maxInFlightPerCaller`) is shared across lanes, so
   * the lanes other than `stop` must add up to LESS than it: then no caller can fill its own slots with sends and have
   * its `stop` answer `busy` (docs/process-bus.md "Lanes").
   */
  readonly lanes: Readonly<Record<string, number>>;
  /** Present: the process runs only while it is used (`on-demand.ts`). Absent: from boot until the daemon stops. */
  readonly onDemand?: OnDemandTimes;
}

/** How long a process that runs only while used stays without a call, and how long a call waits for its start. */
export interface OnDemandTimes {
  readonly idleMs: number;
  readonly startMs: number;
}

/**
 * The Tail host. Memory (S4): 631 MB PSS at 300 ferret-tails with every hot window loaded (M), 15 MB with the hot window
 * loaded lazily (M), a steady-state streaming peak of 717-750 MB (M) and a probe-load peak of 1.31 GB in the worst run
 * (M, note 1). The slice must leave room for that peak: high 1.5 GiB, max 2 GiB (G: the peak was never run inside a
 * slice). The beat is the default pair: the longest stall the spike saw on the host's loop was ~110 ms (a SQLite flush)
 * and the worst bus ping 32 ms (M), so five missed seconds is a hung host, never a busy one. Lane sizes are G: the bus
 * moved 50-65k messages/s at any N (M), so a lane is a fairness bound and never the throughput limit.
 */
export const TAILS: HostedKind = {
  kind: 'tails' as ProcessKind,
  word: 'tails',
  slice: 'tails',
  memoryHighBytes: Math.round(1.5 * GIB),
  memoryMaxBytes: 2 * GIB,
  tasksMax: 512,
  cpuWeight: 100,
  heartbeat: { heartbeatMs: BUS_LIMITS.heartbeatMs, missedBeats: BUS_LIMITS.missedBeats },
  lanes: { translate: 5, send: 5, approval: 2, mcp: 3, stop: 4 },
};

/**
 * The Work host: a project's file list. Memory: 300 MB at most over ten lists of about 100,000 files, 147 MB five seconds later (M,
 * a bare program); the limits leave room for several such projects (G). A start takes 0.1-0.4 s (M), so a call waits a few seconds
 * for one on a busy machine (G) and the idle time (G) only has to outlast a person who looks for one file after another.
 */
const WORK: HostedKind = {
  kind: 'work' as ProcessKind,
  word: 'work',
  slice: 'work',
  memoryHighBytes: 768 * MIB,
  memoryMaxBytes: GIB,
  tasksMax: 512,
  cpuWeight: 50,
  heartbeat: { heartbeatMs: BUS_LIMITS.heartbeatMs, missedBeats: BUS_LIMITS.missedBeats },
  lanes: { default: 8, stop: 4 },
  onDemand: { idleMs: 10 * 60_000, startMs: 5_000 },
};

export const HOSTED_KINDS: readonly HostedKind[] = Object.freeze([TAILS, WORK]);

/**
 * No helper is squeezed below this. The Tail host was measured at 717 to 750 MB in use (300 tails), and a helper that is ended again and again
 * costs more than a large one.
 */
const SMALLEST_BYTES = 1024 * MIB;

/**
 * The kind as it runs on a computer with this much memory: an eighth of it at most but 1 GiB at least, the soft edge in the same proportion. The registry's
 * numbers are for a large computer; on 8 GB the Tail host's 2 GB would be a quarter of everything, and it stands outside the ferrets' budget.
 */
export function sizedKind(kind: HostedKind, machineBytes: number): HostedKind {
  const most = Math.max(SMALLEST_BYTES, Math.floor(machineBytes / 8));
  if (kind.memoryMaxBytes <= most) return kind;
  return {
    ...kind,
    memoryMaxBytes: most,
    memoryHighBytes: Math.floor((kind.memoryHighBytes / kind.memoryMaxBytes) * most),
  };
}

/** The kind a `fyd <word>` starts, or `undefined` for any other word. */
export function hostedKindForWord(word: string | undefined): HostedKind | undefined {
  return HOSTED_KINDS.find(kind => kind.word === word);
}

export function hostedKindFor(kind: ProcessKind): HostedKind | undefined {
  return HOSTED_KINDS.find(registered => registered.kind === kind);
}

/**
 * Whether a registered kind is one the host may run: its beat inside the bus's bounds, and its lanes small enough that
 * `stop` always has a slot. A reason, or `undefined` when it is sound. A registry that fails this is a build error.
 */
export function unsoundKind(kind: HostedKind): string | undefined {
  const { heartbeatMs, missedBeats } = BUS_HEARTBEAT_RANGE;
  if (kind.heartbeat.heartbeatMs < heartbeatMs.min || kind.heartbeat.heartbeatMs > heartbeatMs.max)
    return `${kind.word}: the beat interval is outside the bus's range`;
  if (kind.heartbeat.missedBeats < missedBeats.min || kind.heartbeat.missedBeats > missedBeats.max)
    return `${kind.word}: the missed-beat count is outside the bus's range`;
  const others = Object.entries(kind.lanes)
    .filter(([lane]) => lane !== 'stop')
    .reduce((total, [, size]) => total + size, 0);
  if (others >= BUS_LIMITS.maxInFlightPerCaller)
    return `${kind.word}: its lanes could fill a caller's slots and starve stop`;
  if (kind.memoryHighBytes >= kind.memoryMaxBytes) return `${kind.word}: MemoryHigh must be below MemoryMax`;
  return undefined;
}

/** The bus's per-kind beat port over the registry: a kind nobody registered gets the defaults. */
export const kindHeartbeats: BusKindHeartbeat = {
  heartbeatFor: kind =>
    hostedKindFor(kind)?.heartbeat ?? { heartbeatMs: BUS_LIMITS.heartbeatMs, missedBeats: BUS_LIMITS.missedBeats },
};
