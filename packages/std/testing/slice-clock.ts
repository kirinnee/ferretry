import { closeSync, openSync, readFileSync, readSync } from 'node:fs';

/**
 * THE ONE CLOCK a perf test measures main-thread time with: wall clock MINUS the time the thread was kept from running
 * by the HOST, so a busy or capped runner is not charged to the code. Everything that measures a slice, a gap or a
 * call (the shared gap helper, the turn watch, the state upgrade, the worker-db rig) reads this one clock; nothing
 * keeps a second implementation. Three things are taken off, each from the counter the kernel keeps for it:
 *
 *  1. **Run-queue wait** (`/proc/self/task/<pid>/schedstat`, field 2): runnable but waiting for a core. Always subtracted.
 *  2. **CPU-quota throttling** (cgroup v2 `cpu.stat` `throttled_usec`, this cgroup and every ancestor the process can
 *     see): the cgroup's quota ran out and the kernel stopped it, which run-queue wait does NOT show. Subtracted, but
 *     never below the time the thread really ran (schedstat field 1), because the counter is the cgroup's, summed over
 *     its CPUs, and is not the thread's own.
 *  3. **Hypervisor steal** (`/proc/stat`, `cpu` line, `steal`): the VM's vCPU was taken away; neither of the above sees
 *     it. NOT subtracted: it is a whole-machine counter in 10 ms ticks, so it cannot be attributed to one thread or one
 *     slice. A sample in which it advanced is MARKED starved (`starvation().starvedSamples`) and the gap helper prints
 *     a `perf-note:` line, so the report says so instead of the number looking clean.
 *
 * Time spent blocked, spinning or working still counts in full: only time the thread was runnable-but-not-running, or
 * the cgroup was capped, comes off. DECLARED GAPS: (a) without schedstat (macOS) the clock is plain wall clock, as is a
 * runner with no cgroup v2 quota counter; (b) a slice the thread spent blocked on its own while its cgroup was also
 * throttled is excused up to the throttled time, bounded below by the CPU the thread used; (c) steal is marked, not
 * subtracted; (d) a thread that is not the main thread is not covered (schedstat is read for the main thread).
 */

/** One reading of the main thread's scheduler counters, in ms. */
export interface SchedReading {
  /** Time runnable but waiting for a core. */
  readonly runQueueMs: number;
  /** Time on a CPU. */
  readonly cpuMs: number;
}

/** One reading of the cgroup quota counters. */
export interface ThrottleReading {
  /** Total time the cgroup(s) were throttled, in ms (summed over the cgroup and its ancestors). */
  readonly throttledMs: number;
  /** How many periods were throttled. */
  readonly periods: number;
}

/** Where a clock reads from. Every reader is optional: an absent one is a counter this machine does not publish. */
export interface ClockSources {
  /** The wall clock, in ms. */
  readonly wallMs: () => number;
  readonly sched?: () => SchedReading;
  readonly throttle?: () => ThrottleReading;
  /** Cumulative hypervisor steal, in ms. */
  readonly stealMs?: () => number;
}

/** What the clock has taken off, or marked, since it started. */
export interface Starvation {
  /** Run-queue wait subtracted. */
  readonly runQueueMs: number;
  /** Quota throttling subtracted. */
  readonly throttledMs: number;
  /** Hypervisor steal seen (NOT subtracted). */
  readonly stealMs: number;
  /** Clock reads in which throttling or steal advanced: the samples that were starved. */
  readonly starvedSamples: number;
  /** Which counters this machine publishes. */
  readonly sources: { readonly schedstat: boolean; readonly cgroupThrottle: boolean; readonly steal: boolean };
}

/** The clock: `now()` is what a slice is a difference of. */
export interface SliceClock {
  /** Wall clock minus what the host kept the thread from running (see the file header). Monotonic. */
  now(): number;
  /** What was taken off or marked so far. */
  starvation(): Starvation;
}

/** `schedstat` is `<on-cpu ns> <run-queue-wait ns> <timeslices>`. */
export const parseSchedstat = (text: string): SchedReading | undefined => {
  const [cpu, wait] = text.trim().split(/\s+/).map(Number);
  if (cpu === undefined || wait === undefined || !Number.isFinite(cpu) || !Number.isFinite(wait)) return undefined;
  return { cpuMs: cpu / 1e6, runQueueMs: wait / 1e6 };
};

/** A cgroup v2 `cpu.stat`: `throttled_usec` and `nr_throttled`; `undefined` when it carries no throttling fields. */
export const parseCpuStat = (text: string): ThrottleReading | undefined => {
  const fields = new Map<string, number>();
  for (const line of text.split('\n')) {
    const [key, value] = line.trim().split(/\s+/);
    if (key !== undefined && value !== undefined) fields.set(key, Number(value));
  }
  const usec = fields.get('throttled_usec');
  if (usec === undefined || !Number.isFinite(usec)) return undefined;
  return { throttledMs: usec / 1e3, periods: fields.get('nr_throttled') ?? 0 };
};

/** The aggregate `cpu` line of `/proc/stat`: user nice system idle iowait irq softirq STEAL …, in USER_HZ (100) ticks. */
export const parseSteal = (text: string): number | undefined => {
  const line = text.split('\n', 1)[0] ?? '';
  if (!line.startsWith('cpu ')) return undefined;
  const steal = Number(line.trim().split(/\s+/)[8]);
  return Number.isFinite(steal) ? steal * 10 : undefined;
};

/** The cgroup v2 directories of a `/proc/<pid>/cgroup` text: the process's own, then each ancestor up to the root. */
export const cgroupChain = (cgroupText: string): string[] => {
  const own = cgroupText.split('\n').find(line => line.startsWith('0::'));
  if (own === undefined) return [];
  const parts = own.slice(3).trim().split('/').filter(Boolean);
  return parts.map((_, depth) => `/${parts.slice(0, parts.length - depth).join('/')}`).concat('/');
};

/** A file kept open and re-read from offset 0 (a `/proc` or cgroup file is regenerated on every read). */
const reopened = (path: string): (() => string) | undefined => {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch {
    return undefined;
  }
  const buffer = Buffer.alloc(8192);
  let dead = false;
  return () => {
    if (dead) return '';
    try {
      return buffer.toString('utf8', 0, readSync(fd, buffer, 0, buffer.length, 0));
    } catch {
      dead = true;
      closeSync(fd);
      return '';
    }
  };
};

/** Where the real sources read from; every path can be pointed at a fixture. */
export interface SourcePaths {
  readonly schedstat: string;
  readonly cgroupOfProcess: string;
  readonly cgroupMount: string;
  readonly procStat: string;
}

const REAL_PATHS: SourcePaths = {
  schedstat: `/proc/self/task/${process.pid}/schedstat`,
  cgroupOfProcess: '/proc/self/cgroup',
  cgroupMount: '/sys/fs/cgroup',
  procStat: '/proc/stat',
};

/** The sources this machine publishes: each missing counter is simply absent. */
export const fileSources = (paths: SourcePaths = REAL_PATHS, throttleReadEveryMs = 2): ClockSources => {
  const sched = ((): (() => SchedReading) | undefined => {
    const read = reopened(paths.schedstat);
    if (read === undefined || parseSchedstat(read()) === undefined) return undefined;
    return () => parseSchedstat(read()) ?? { cpuMs: 0, runQueueMs: 0 };
  })();
  const throttle = ((): (() => ThrottleReading) | undefined => {
    let text = '';
    try {
      text = readFileSync(paths.cgroupOfProcess, 'utf8');
    } catch {
      return undefined;
    }
    // Only a cgroup with a quota can throttle: one whose `cpu.max` says `max` is skipped (read once, here), which leaves
    // none on an unlimited machine and keeps a clock read cheap (the turn watch reads it hundreds of times a tick).
    const limited = (dir: string): boolean => {
      try {
        return !readFileSync(`${paths.cgroupMount}${dir === '/' ? '' : dir}/cpu.max`, 'utf8').startsWith('max');
      } catch {
        return true;
      }
    };
    const readers = cgroupChain(text)
      .filter(limited)
      .map(dir => reopened(`${paths.cgroupMount}${dir === '/' ? '' : dir}/cpu.stat`))
      .filter((read): read is () => string => read !== undefined && parseCpuStat(read()) !== undefined);
    if (readers.length === 0) return undefined;
    // The counters move in whole scheduler periods (tens of ms): a read under `throttleReadEveryMs` old tells the same story.
    let at = Number.NEGATIVE_INFINITY;
    let cached: ThrottleReading = { throttledMs: 0, periods: 0 };
    return () => {
      const now = performance.now();
      if (now - at < throttleReadEveryMs) return cached;
      let throttledMs = 0;
      let periods = 0;
      for (const read of readers) {
        const one = parseCpuStat(read());
        throttledMs += one?.throttledMs ?? 0;
        periods += one?.periods ?? 0;
      }
      at = now;
      cached = { throttledMs, periods };
      return cached;
    };
  })();
  const stealMs = ((): (() => number) | undefined => {
    const read = reopened(paths.procStat);
    if (read === undefined || parseSteal(read()) === undefined) return undefined;
    // /proc/stat is regenerated per CPU on every read and counts in 10 ms ticks: reading it more often than every 5 ms
    // costs more than it can tell.
    let at = Number.NEGATIVE_INFINITY;
    let cached = 0;
    return () => {
      const now = performance.now();
      if (now - at >= 5) {
        cached = parseSteal(read()) ?? cached;
        at = now;
      }
      return cached;
    };
  })();
  return { wallMs: () => performance.now(), sched, throttle, stealMs };
};

/** A clock over `sources` (injectable, so the arithmetic is tested with fake counters). */
export const createSliceClock = (sources: ClockSources): SliceClock => {
  const { wallMs, sched, throttle, stealMs } = sources;
  let lastWall = wallMs();
  let lastSched = sched?.();
  let lastThrottle = throttle?.();
  let lastSteal = stealMs?.();
  let charged = lastWall;
  let runQueueTaken = 0;
  let throttledTaken = 0;
  let stealSeen = 0;
  let starvedSamples = 0;
  return {
    now: () => {
      const wall = wallMs();
      const elapsed = Math.max(0, wall - lastWall);
      lastWall = wall;
      let waited = 0;
      let ran = 0;
      if (sched !== undefined && lastSched !== undefined) {
        const reading = sched();
        waited = Math.max(0, reading.runQueueMs - lastSched.runQueueMs);
        ran = Math.max(0, reading.cpuMs - lastSched.cpuMs);
        lastSched = reading;
      }
      const afterQueue = Math.max(0, elapsed - waited);
      let throttled = 0;
      let starved = false;
      if (throttle !== undefined && lastThrottle !== undefined) {
        const reading = throttle();
        const advanced = Math.max(0, reading.throttledMs - lastThrottle.throttledMs);
        lastThrottle = reading;
        // Never below the CPU the thread really used: the counter is the cgroup's, not the thread's.
        throttled = Math.min(advanced, Math.max(0, afterQueue - ran));
        starved = advanced > 0;
      }
      if (stealMs !== undefined && lastSteal !== undefined) {
        const reading = stealMs();
        const taken = Math.max(0, reading - lastSteal);
        lastSteal = reading;
        stealSeen += taken;
        if (taken > 0) starved = true;
      }
      if (starved) starvedSamples += 1;
      runQueueTaken += Math.min(waited, elapsed);
      throttledTaken += throttled;
      charged += afterQueue - throttled;
      return charged;
    },
    starvation: () => ({
      runQueueMs: runQueueTaken,
      throttledMs: throttledTaken,
      stealMs: stealSeen,
      starvedSamples,
      sources: { schedstat: sched !== undefined, cgroupThrottle: throttle !== undefined, steal: stealMs !== undefined },
    }),
  };
};

/** The process's one clock, over the real counters. */
export const sliceClock: SliceClock = createSliceClock(fileSources());

/** `sliceClock.now()`: wall minus run-queue wait and quota throttling (see the file header for what is declared). */
export const sliceClockMs = (): number => sliceClock.now();
