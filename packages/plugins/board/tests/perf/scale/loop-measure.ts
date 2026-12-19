import { readFileSync } from 'node:fs';
import { percentileOf } from '@ferretry/std/testing/gaps';

/**
 * What the index stall bench measures about one stretch of time, on this process: how busy the MAIN thread was, how late the event loop
 * ran a 10 ms timer, how long routes took, what the process spent on every thread, its memory, and how many file calls it made.
 * Everything is read from the running process (no tool outside it), so the same code runs on the base and after each fix.
 */

/** Linux counts a thread's time in clock ticks; the tick is 100 per second on every Linux this runs on. */
const TICKS_PER_SECOND = 100;
const STALL_PERIOD_MS = 10;
const RSS_PERIOD_MS = 250;

/** The main thread's CPU so far (user + system), in ms; `undefined` where `/proc/thread-self/stat` does not exist (macOS). */
function mainThreadCpuMs(): number | undefined {
  try {
    const text = readFileSync('/proc/thread-self/stat', 'utf8');
    // The command name sits in parentheses and may hold spaces: the fields count from the last `)`. utime and stime are fields 14 and 15.
    const fields = text.slice(text.lastIndexOf(')') + 2).split(' ');
    return ((Number(fields[11]) + Number(fields[12])) * 1000) / TICKS_PER_SECOND;
  } catch {
    return undefined;
  }
}

interface Percentiles {
  readonly count: number;
  readonly p50: number;
  /** The statistic a gate blocks on (`@ferretry/std/testing/gaps`); the p99 is only reported. */
  readonly p90: number;
  readonly p99: number;
  readonly max: number;
  /** Every sample, for the shared verdict (`holdProblems` / `callProblems`). */
  readonly samples: readonly number[];
}

function percentiles(samples: readonly number[]): Percentiles {
  if (samples.length === 0) return { count: 0, p50: 0, p90: 0, p99: 0, max: 0, samples };
  return {
    count: samples.length,
    p50: percentileOf(samples, 0.5),
    p90: percentileOf(samples, 0.9),
    p99: percentileOf(samples, 0.99),
    max: Math.max(...samples),
    samples,
  };
}

/** Counts every call made on an object's methods, by name (a file layer is wrapped in one of these to count its calls). */
export class CallCounter {
  readonly counts = new Map<string, number>();
  wrap<T extends object>(target: T, prefix = ''): T {
    return new Proxy(target, {
      get: (object, property, receiver) => {
        const value = Reflect.get(object, property, receiver) as unknown;
        if (typeof value !== 'function' || typeof property !== 'string') return value;
        return (...args: unknown[]) => {
          this.counts.set(`${prefix}${property}`, (this.counts.get(`${prefix}${property}`) ?? 0) + 1);
          return (value as (...a: unknown[]) => unknown).apply(object, args);
        };
      },
    });
  }
  snapshot(): ReadonlyMap<string, number> {
    return new Map(this.counts);
  }
  total(): number {
    return [...this.counts.values()].reduce((sum, each) => sum + each, 0);
  }
}

const megabytes = (bytes: number): number => Math.round((bytes / 1024 / 1024) * 10) / 10;

export interface Measured {
  readonly seconds: number;
  /** Main-thread CPU ÷ wall time, in %; `undefined` where it is not measured. */
  readonly mainBusyPct: number | undefined;
  /** How late a 10 ms timer ran (ms). */
  readonly stall: Percentiles;
  /** Process CPU, every thread, ÷ wall time, in % of one core. */
  readonly processCpuPct: number;
  readonly rssMb: { readonly start: number; readonly peak: number; readonly end: number };
  readonly latency: Readonly<Record<string, Percentiles>>;
  /** File calls made in the window, by name. */
  readonly fsCalls: Readonly<Record<string, number>>;
}

/** A probe: `run` is timed every `everyMs` while the window is open, under a name the result carries. */
export interface Probe {
  readonly name: string;
  readonly everyMs: number;
  readonly run: () => Promise<unknown>;
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Measures `work` (which may itself take any time): the loop-lateness sampler, the RSS sampler and every probe run beside it and stop
 * when it ends. `counters` are read before and after, so a window reports only its own file calls.
 */
export async function measure<T>(
  work: () => Promise<T>,
  options: { readonly probes?: readonly Probe[]; readonly counters?: readonly CallCounter[] } = {},
): Promise<{ readonly result: T; readonly measured: Measured }> {
  const counters = options.counters ?? [];
  const before = counters.map(counter => counter.snapshot());
  const startWall = performance.now();
  const startMain = mainThreadCpuMs();
  const startProcess = process.cpuUsage();
  const rssStart = process.memoryUsage.rss();
  let rssPeak = rssStart;
  let open = true;
  const stalls: number[] = [];
  const timings = new Map<string, number[]>((options.probes ?? []).map(probe => [probe.name, []]));

  const sampler = (async () => {
    while (open) {
      const asked = performance.now();
      await sleep(STALL_PERIOD_MS);
      stalls.push(Math.max(0, performance.now() - asked - STALL_PERIOD_MS));
    }
  })();
  const memory = (async () => {
    while (open) {
      rssPeak = Math.max(rssPeak, process.memoryUsage.rss());
      await sleep(RSS_PERIOD_MS);
    }
  })();
  const probing = (options.probes ?? []).map(async probe => {
    while (open) {
      const asked = performance.now();
      await probe.run();
      (timings.get(probe.name) as number[]).push(performance.now() - asked);
      await sleep(probe.everyMs);
    }
  });

  const result = await work();
  const wallMs = performance.now() - startWall;
  const endMain = mainThreadCpuMs();
  const used = process.cpuUsage(startProcess);
  open = false;
  await Promise.all([sampler, memory, ...probing]);
  const rssEnd = process.memoryUsage.rss();
  rssPeak = Math.max(rssPeak, rssEnd);

  const calls: Record<string, number> = {};
  counters.forEach((counter, index) => {
    for (const [name, count] of counter.snapshot()) {
      const difference = count - (before[index]?.get(name) ?? 0);
      if (difference > 0) calls[name] = difference;
    }
  });
  const measured: Measured = {
    seconds: Math.round(wallMs / 100) / 10,
    mainBusyPct:
      startMain === undefined || endMain === undefined
        ? undefined
        : Math.round(((endMain - startMain) / wallMs) * 1000) / 10,
    stall: percentiles(stalls),
    processCpuPct: Math.round(((used.user + used.system) / 1000 / wallMs) * 1000) / 10,
    rssMb: { start: megabytes(rssStart), peak: megabytes(rssPeak), end: megabytes(rssEnd) },
    latency: Object.fromEntries([...timings].map(([name, samples]) => [name, percentiles(samples)])),
    fsCalls: calls,
  };
  return { result, measured };
}

/** Holds the window open for `ms` of real time (idle scenarios), while the probes and samplers run beside it. */
export const hold = async (ms: number): Promise<void> => await sleep(ms);
