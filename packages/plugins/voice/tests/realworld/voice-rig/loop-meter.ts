/**
 * THE LOOP METER: how long the process's event loop was kept from running, and how much of one core the process used over
 * the window (`process.cpuUsage`, user + system: Bun does not implement `eventLoopUtilization`, it answers 0). One meter per
 * measured window.
 *
 * TWO readings of the same loop, because a percentile cannot see a long block: `monitorEventLoopDelay` records ONE sample per
 * timer firing, so a 0.8 s block is 1 sample in ~2,000 and p99 reads 0 while max reads 809 ms. So the meter also runs its own
 * 10 ms timer and reports the TIME BLOCKED (the sum of every delay past {@link BLOCK_MS}, as ms and as a percent of the
 * window) and the longest single tick. A gate on "the loop stays free" reads `maxMs` / `longestTickMs` / `blockedMs`, never p99.
 * This process stands in for the daemon's main thread: it runs the real `VoiceStream`, the bridge and the shaper, so the
 * number is an upper bound on what the stream code alone costs and says so in the README.
 */
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';

export interface LoopReading {
  /** Milliseconds of delay past the 10 ms timer. */
  readonly p50Ms: number;
  readonly p99Ms: number;
  readonly maxMs: number;
  /** The sum of every timer delay over {@link BLOCK_MS}: how long the loop was held from running, in ms. */
  readonly blockedMs: number;
  /** `blockedMs` as a percent of the window. */
  readonly blockedPct: number;
  /** The longest single delay of the rig's own timer, ms (what a stream tick would have waited). */
  readonly longestTickMs: number;
  /** Percent of ONE core the whole process used over the window: the main thread plus Bun's helper threads (GC, I/O). */
  readonly cpuPct: number;
  readonly seconds: number;
}

const NS = 1e6;
const TICK_MS = 10;
/** A delay past this counts as blocked time. */
const BLOCK_MS = 50;

/** Pure: the blocked time (sum of the delays over the threshold) and the longest delay of a list of timer delays, ms. */
export function blockedOf(delaysMs: readonly number[]): { blockedMs: number; longestMs: number } {
  let blockedMs = 0;
  let longestMs = 0;
  for (const delay of delaysMs) {
    if (delay > BLOCK_MS) blockedMs += delay;
    longestMs = Math.max(longestMs, delay);
  }
  return { blockedMs, longestMs };
}

export interface LoopMeter {
  stop(): LoopReading;
}

export function startLoopMeter(): LoopMeter {
  const histogram = monitorEventLoopDelay({ resolution: 10 });
  histogram.enable();
  const began = performance.now();
  const before = process.cpuUsage();
  const delays: number[] = [];
  let last = performance.now();
  let live = true;
  const timer = setInterval(() => {
    const at = performance.now();
    delays.push(Math.max(0, at - last - TICK_MS));
    last = at;
  }, TICK_MS);
  return {
    stop() {
      const ended = performance.now();
      // A block that is still going when the window ends counts up to the end.
      if (live) delays.push(Math.max(0, ended - last - TICK_MS));
      live = false;
      clearInterval(timer);
      histogram.disable();
      const used = process.cpuUsage(before);
      const seconds = (ended - began) / 1000;
      // The histogram counts the timer's whole interval; what the loop was kept from is the part past 10 ms.
      const over = (ns: number): number => Math.max(0, ns / NS - 10);
      const { blockedMs, longestMs } = blockedOf(delays);
      return {
        p50Ms: over(histogram.percentile(50)),
        p99Ms: over(histogram.percentile(99)),
        maxMs: over(histogram.max),
        blockedMs,
        blockedPct: (blockedMs / (seconds * 1000)) * 100,
        longestTickMs: longestMs,
        cpuPct: ((used.user + used.system) / 1000 / (seconds * 1000)) * 100,
        seconds,
      };
    },
  };
}
