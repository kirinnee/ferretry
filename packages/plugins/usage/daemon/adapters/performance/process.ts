import type { SelfCountersPort } from '@ferretry/kernel/contract';
import type { StackFrame, StackSample } from '../../lib/performance/window.ts';

/** One reading of the process's own counters; every counter is cumulative since the process started. */
export interface ProcessReading {
  readonly cpuUserMicros: number;
  readonly cpuSystemMicros: number;
  readonly rssBytes: number;
  readonly heapUsedBytes: number;
  readonly externalBytes: number;
  readonly voluntaryContextSwitches: number;
  readonly involuntaryContextSwitches: number;
  /** Read and write system calls, sockets included; where the platform reports them (Linux). */
  readonly syscalls?: { readonly reads: number; readonly writes: number };
  /** CPU used by children this process has reaped; where the platform reports it (Linux). */
  readonly childrenCpuMs?: number;
}

/** `syscr` and `syscw` from `/proc/<pid>/io`; `undefined` when either is missing. */
export function procIoSyscalls(text: string): { reads: number; writes: number } | undefined {
  const field = (name: string): number | undefined => {
    const match = new RegExp(`^${name}:\\s*(\\d+)`, 'mu').exec(text);
    return match?.[1] === undefined ? undefined : Number(match[1]);
  };
  const reads = field('syscr');
  const writes = field('syscw');
  return reads === undefined || writes === undefined ? undefined : { reads, writes };
}

/**
 * `cutime + cstime` from `/proc/<pid>/stat`, in milliseconds (100 clock ticks a second on every Linux the daemon ships for). The
 * command name in field 2 may hold spaces and parentheses, so fields count from the LAST `)`; state is field 3, so cutime (16)
 * and cstime (17) are at offsets 13 and 14 after it.
 */
export function procStatChildrenCpuMs(text: string): number | undefined {
  const close = text.lastIndexOf(')');
  if (close < 0) return undefined;
  const fields = text
    .slice(close + 2)
    .trim()
    .split(/\s+/u);
  const cutime = Number(fields[13]);
  const cstime = Number(fields[14]);
  return Number.isFinite(cutime) && Number.isFinite(cstime) ? ((cutime + cstime) * 1_000) / 100 : undefined;
}

/**
 * The process's own counters: CPU, memory and context switches from the runtime, and on Linux its read and write system calls
 * and its reaped children's CPU through the kernel's `selfCounters` port, which reads those two files of THIS process and
 * nothing else. Elsewhere, or where a file cannot be read, those two are absent: a report never invents them.
 */
export async function readProcess(counters: SelfCountersPort): Promise<ProcessReading> {
  const cpu = process.cpuUsage();
  const memory = process.memoryUsage();
  const usage = process.resourceUsage();
  const linux = counters.platform === 'linux';
  const [io, stat] = linux
    ? await Promise.all([counters.io().catch(() => undefined), counters.stat().catch(() => undefined)])
    : [undefined, undefined];
  const syscalls = io === undefined ? undefined : procIoSyscalls(io);
  const childrenCpuMs = stat === undefined ? undefined : procStatChildrenCpuMs(stat);
  return {
    cpuUserMicros: cpu.user,
    cpuSystemMicros: cpu.system,
    rssBytes: memory.rss,
    heapUsedBytes: memory.heapUsed,
    externalBytes: memory.external,
    voluntaryContextSwitches: usage.voluntaryContextSwitches,
    involuntaryContextSwitches: usage.involuntaryContextSwitches,
    ...(syscalls === undefined ? {} : { syscalls }),
    ...(childrenCpuMs === undefined ? {} : { childrenCpuMs }),
  };
}

/** Samples of the main thread's JavaScript stack, taken by the runtime while the loop runs. */
export interface StackSampler {
  drain(): readonly StackSample[];
  discard(): void;
}

/** What JavaScriptCore reports for a line or column it does not know. */
const UNKNOWN_POSITION = 4_294_967_295;

interface JscFrame {
  readonly name?: string;
  readonly sourceURL?: string;
  readonly line?: number;
}
interface JscProfiler {
  readonly startSamplingProfiler: () => void;
  readonly samplingProfilerStackTraces: () => unknown;
}

function jscFrame(frame: JscFrame): StackFrame {
  const line = frame.line === undefined || frame.line === UNKNOWN_POSITION ? undefined : frame.line;
  return {
    name: frame.name ?? '',
    ...(frame.sourceURL === undefined || frame.sourceURL === '' ? {} : { url: frame.sourceURL }),
    ...(line === undefined ? {} : { line }),
  };
}

/** The samples in JavaScriptCore's report, innermost frame first; anything unrecognised is no samples. */
export function jscSamples(report: unknown): readonly StackSample[] {
  const traces = (report as { traces?: ReadonlyArray<{ frames?: readonly JscFrame[] }> } | undefined)?.traces;
  return Array.isArray(traces) ? traces.map(trace => ({ frames: (trace.frames ?? []).map(jscFrame) })) : [];
}

/**
 * The main thread's stack, sampled by JavaScriptCore's own sampling profiler: what fills a profile's "Hot functions". It samples
 * from its own thread and only while JavaScript runs, so an idle daemon pays nothing. JavaScriptCore has no stop and keeps what
 * it sampled until it is handed over, so whoever starts one must drain it on a timer. `bun:jsc` is loaded lazily: a runtime
 * without it is a profile without stacks, never a daemon that cannot start. `load` is the runtime's own module unless a test stands in.
 */
export async function startStackSampler(
  load: () => Promise<unknown> = async () => await import('bun:jsc'),
): Promise<StackSampler | undefined> {
  try {
    const profiler = (await load()) as JscProfiler;
    if (typeof profiler.startSamplingProfiler !== 'function') return undefined;
    profiler.startSamplingProfiler();
    return {
      drain: () => jscSamples(profiler.samplingProfilerStackTraces()),
      // JavaScriptCore has no cheaper way to forget its samples than handing them over, so they are dropped unread.
      discard: () => void profiler.samplingProfilerStackTraces(),
    };
  } catch {
    return undefined;
  }
}
