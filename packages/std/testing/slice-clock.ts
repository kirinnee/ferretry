import { readFileSync } from 'node:fs';

/** The main thread's run-queue wait so far, in ms; `undefined` where the kernel does not publish it. */
const schedstatPath = `/proc/self/task/${process.pid}/schedstat`;
const runQueueMs = ((): (() => number) | undefined => {
  const read = (): number => Number(readFileSync(schedstatPath, 'utf8').split(' ')[1]) / 1e6;
  try {
    return Number.isFinite(read()) ? read : undefined;
  } catch {
    return undefined;
  }
})();

/**
 * Wall clock minus the main thread's run-queue wait; plain wall clock where schedstat is absent. Time spent blocked,
 * spinning or working still counts: only time runnable but waiting for a core is subtracted.
 */
export const sliceClockMs = (): number => performance.now() - (runQueueMs?.() ?? 0);
