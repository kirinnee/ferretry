import { describe, expect, it } from 'bun:test';
import { KeyedMatcher } from '../../../../daemon/lib/secrets/keyed-matcher.ts';

/**
 * CORE-4 round 1b: the file verdict is cooperative (1 MiB slices, the event loop handed back between them), so the
 * longest single run on the main thread while verdicting a 32 MiB file is one slice. The boundary correctness of the
 * slicing is the unit test `keyed-matcher-slices.test.ts`.
 */
describe('the file verdict never holds the main thread for long', () => {
  /** Runs `work` while a 1 ms timer ticks; returns the longest gap between ticks and the total time (ms). */
  const timed = async (work: () => Promise<unknown>): Promise<{ maxGap: number; total: number; ticks: number }> => {
    let last = performance.now();
    let maxGap = 0;
    let ticks = 0;
    const timer = setInterval(() => {
      const now = performance.now();
      maxGap = Math.max(maxGap, now - last);
      last = now;
      ticks += 1;
    }, 1);
    const started = performance.now();
    last = started;
    await work();
    const total = performance.now() - started;
    maxGap = Math.max(maxGap, performance.now() - last);
    clearInterval(timer);
    return { maxGap, total, ticks };
  };

  it('a 32 MiB file with no value in it: the longest single run is one slice, and the timer keeps ticking', async () => {
    const values = new Map<string, string>();
    for (let index = 0; index < 100; index++) values.set(`S${index}`, `fixture-secret-${index}-${'x'.repeat(24)}`);
    const matcher = KeyedMatcher.build(values);
    const file = Buffer.alloc(32 * 1024 * 1024, 0x79);
    await matcher.holds(file); // warm the JIT: the first pass is never the steady state
    const { maxGap, total, ticks } = await timed(async () => await matcher.holds(file));
    // Reported in the PR body (M). The synchronous scan of the same file was one ~280 ms run on this box.
    console.log(`32 MiB verdict: max gap ${maxGap.toFixed(1)} ms, total ${total.toFixed(0)} ms, ${ticks} timer ticks`);
    expect(ticks).toBeGreaterThan(10);
    // Target <= ~16 ms; the bound leaves room for a loaded runner while staying far under the ~280 ms single run.
    expect(maxGap).toBeLessThan(60);
  }, 60_000);
});
