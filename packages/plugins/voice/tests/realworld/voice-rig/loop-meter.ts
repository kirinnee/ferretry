/**
 * THE LOOP METER: how long the process's event loop was kept from running (`monitorEventLoopDelay`: p50/p99/max of the
 * delay of a 10 ms timer) and how much of one core the process used over the window (`process.cpuUsage`, user + system: Bun
 * does not implement `eventLoopUtilization`, it answers 0). One meter per measured window.
 * This process stands in for the daemon's main thread: it runs the real `VoiceStream`, the bridge and the shaper, so the
 * number is an upper bound on what the stream code alone costs and says so in the README.
 */
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';

export interface LoopReading {
  /** Milliseconds of delay past the 10 ms timer. */
  readonly p50Ms: number;
  readonly p99Ms: number;
  readonly maxMs: number;
  /** Percent of ONE core the whole process used over the window: the main thread plus Bun's helper threads (GC, I/O). */
  readonly cpuPct: number;
  readonly seconds: number;
}

const NS = 1e6;

export interface LoopMeter {
  stop(): LoopReading;
}

export function startLoopMeter(): LoopMeter {
  const histogram = monitorEventLoopDelay({ resolution: 10 });
  histogram.enable();
  const began = performance.now();
  const before = process.cpuUsage();
  return {
    stop() {
      histogram.disable();
      const used = process.cpuUsage(before);
      const seconds = (performance.now() - began) / 1000;
      // The histogram counts the timer's whole interval; what the loop was kept from is the part past 10 ms.
      const over = (ns: number): number => Math.max(0, ns / NS - 10);
      return {
        p50Ms: over(histogram.percentile(50)),
        p99Ms: over(histogram.percentile(99)),
        maxMs: over(histogram.max),
        cpuPct: ((used.user + used.system) / 1000 / (seconds * 1000)) * 100,
        seconds,
      };
    },
  };
}
