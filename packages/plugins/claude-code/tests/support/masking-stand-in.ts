import type { Redaction } from '@ferretry/kernel/contract';

/** CORE-4c-3: a stand-in scope with the Vault's shape: sync `text` holds the thread (1 ms per 8 KiB), `textAsync` pays the same in 64 KiB slices with a turn between them. */
export const SECRET = 'sk-ant-api03-PLANTED-0123456789abcdefghijklmnopqrstuvwxyz';
export const MASKED = '*'.repeat(SECRET.length);
export interface Gauge {
  /** Texts over 64 KiB the SYNCHRONOUS `text` was asked for. */
  big: number;
  /** Texts the sliced `textAsync` was asked for. */
  sliced: number;
}
export const standIn = (gauge: Gauge, withAsync: boolean): Redaction => {
  const hold = (ms: number) => {
    const until = performance.now() + ms;
    while (performance.now() < until) {
      /* the cost of a scan */
    }
  };
  const mask = (text: string) => text.split(SECRET).join(MASKED);
  const scope = {
    text: (text: string) => {
      if (text.length > 64 * 1024) gauge.big += 1;
      hold(text.length / 8192);
      return mask(text);
    },
    ...(withAsync
      ? {
          textAsync: async (text: string) => {
            gauge.sliced += 1;
            for (let at = 0; at < text.length; at += 64 * 1024) {
              hold(Math.min(64 * 1024, text.length - at) / 8192);
              await Bun.sleep(0);
            }
            return mask(text);
          },
        }
      : {}),
    lines: (lines: readonly string[]) => lines,
    cells: (grid: unknown) => grid,
  };
  return { read: async (fn: (scope: never) => unknown) => await fn(scope as never) } as unknown as Redaction;
};
/** The main thread's longest hold while `work` runs, over 1 ms ticks. */
export const maxGapOf = async (work: () => Promise<unknown>): Promise<number> => {
  let last = performance.now();
  let maxGap = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    maxGap = Math.max(maxGap, now - last);
    last = now;
  }, 1);
  last = performance.now();
  await work();
  maxGap = Math.max(maxGap, performance.now() - last);
  clearInterval(timer);
  return maxGap;
};
