import { availableParallelism, freemem, loadavg, totalmem } from 'node:os';
import type { MachinePressure } from '../../contract/ports/loop.ts';

/** Machine pressure as numbers only. No process identities, paths or mutable authority. */
export function machinePressure(platform: NodeJS.Platform = process.platform): MachinePressure {
  return {
    loadPerCpu: (loadavg()[0] ?? Number.NaN) / availableParallelism(),
    // Darwin's truly-free pages are not an available-memory measure. Give no system-memory opinion there.
    ...(platform === 'darwin' ? {} : { freeMemoryRatio: freemem() / totalmem() }),
    daemonRssBytes: process.memoryUsage.rss(),
  };
}
