import { describe, expect, it } from 'bun:test';
import { maskedPageText, pageMask } from '../../daemon/masked-text.ts';
import { slicedRedaction, type SlicedCalls } from '../support/sliced-redaction.ts';

/**
 * CORE-4c-4: a page's words never hold the main thread. The stand-in Vault spends 50 ns per character (the real keyed
 * matcher on a flood of key prefixes costs about that, M, `core/vault/tests/perf/.../async-masks.test.ts`: 1 MiB in
 * 98-152 ms synchronously) in ONE block by `text` and in 16 KiB pieces by `textAsync`, so what is measured is that the
 * callers ask the sliced door. Caps (D): a read's text 200,000 characters (`worker/protocol.ts` MAX_READ_TEXT_CHARS),
 * the whole-page gate's text 2,800,002 (the CORE-4b table, `target/lib/contracts.ts` via `daemon/index.ts`).
 */
const COST_MS_PER_1000_CHARS = 0.05;
const SECRET = 'hunter2-page-secret';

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

const pageOf = (size: number): string =>
  `a line of the page ${SECRET} and its words\n`.repeat(Math.ceil(size / 40)).slice(0, size);
const calls = (): SlicedCalls => ({ sync: [], sliced: [] });

describe('a page read never holds the main thread for long', () => {
  it('the whole-page gate (2,800,002 characters): max gap under 60 ms, where the synchronous door held it far longer', async () => {
    const text = pageOf(2_800_002);
    const before = await timed(async () => {
      await slicedRedaction(SECRET, calls(), COST_MS_PER_1000_CHARS).read(scope => scope.text(text));
    });
    const after = await timed(
      async () => await pageMask(slicedRedaction(SECRET, calls(), COST_MS_PER_1000_CHARS))(text),
    );
    console.log(
      `gate 2,800,002 chars: before max gap ${before.maxGap.toFixed(1)} ms; after max gap ${after.maxGap.toFixed(1)} ms, ${after.ticks} ticks`,
    );
    expect(before.maxGap).toBeGreaterThan(60);
    expect(after.ticks).toBeGreaterThan(50);
    expect(after.maxGap).toBeLessThan(60);
  }, 60_000);

  it('a read (200,000 characters): max gap under 60 ms and the timer keeps ticking', async () => {
    const text = pageOf(200_000);
    const before = await timed(async () => {
      await slicedRedaction(SECRET, calls(), COST_MS_PER_1000_CHARS).read(scope => scope.text(text));
    });
    const after = await timed(
      async () =>
        await slicedRedaction(SECRET, calls(), COST_MS_PER_1000_CHARS).read(scope => maskedPageText(scope, text)),
    );
    console.log(
      `read 200,000 chars: before max gap ${before.maxGap.toFixed(1)} ms; after max gap ${after.maxGap.toFixed(1)} ms, ${after.ticks} ticks`,
    );
    expect(after.ticks).toBeGreaterThan(5);
    expect(after.maxGap).toBeLessThan(60);
  }, 60_000);
});
