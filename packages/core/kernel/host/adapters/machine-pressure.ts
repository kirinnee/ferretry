import { availableParallelism, freemem, loadavg, totalmem } from 'node:os';

/** Machine pressure as numbers only. No process identities, paths or mutable authority. */
export function machinePressure(): {
  readonly loadPerCpu: number;
  readonly freeMemoryRatio: number;
  readonly daemonRssBytes: number;
} {
  return {
    loadPerCpu: (loadavg()[0] ?? Number.NaN) / availableParallelism(),
    freeMemoryRatio: freemem() / totalmem(),
    daemonRssBytes: process.memoryUsage.rss(),
  };
}
