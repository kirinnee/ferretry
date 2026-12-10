import { describe, expect, test } from 'bun:test';
import type { Redaction, RedactionScope } from '@ferretry/kernel/contract';
import { maskedSummary } from '../../daemon/lib/masked-summary.ts';

/**
 * CORE-4c-5: an investigator's `summary.md` never holds the main thread. Cap (D): a `signal done` message, 48,933,548 bytes
 * (`core/ferrets/daemon/lib/http/body.ts` MAX_REQUEST_BODY_BYTES; no schema cap at `lib/protocol/session.ts:659`). The
 * stand-in Vault spends 50 ns per character (the real keyed matcher on a flood of key prefixes, M,
 * `core/vault/tests/perf/.../async-masks.test.ts`) in one block by `text`, in 16 KiB pieces by `textAsync`.
 */
const SECRET = 'hunter2-warden-secret';
const star = (text: string): string => text.split(SECRET).join('*'.repeat(SECRET.length));
const burn = (characters: number): void => {
  const until = performance.now() + (0.05 * characters) / 1000;
  while (performance.now() < until);
};
const bigText = (size: number): string =>
  `a line of the report ${SECRET} and its words\n`.repeat(Math.ceil(size / 45)).slice(0, size);

function slicedRedaction(): Redaction {
  const scope: RedactionScope = {
    text: text => {
      burn(text.length);
      return star(text);
    },
    textAsync: async text => {
      for (let at = 0; at < text.length; at += 16_384) {
        burn(Math.min(16_384, text.length - at));
        await new Promise(resolve => setImmediate(resolve));
      }
      return star(text);
    },
    cells: grid => grid,
    lines: lines => lines.map(star),
  };
  return { read: async fn => await fn(scope) };
}

const timed = async (work: () => Promise<unknown>): Promise<{ maxGap: number; ticks: number }> => {
  let last = performance.now();
  let maxGap = 0;
  let ticks = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    maxGap = Math.max(maxGap, now - last);
    last = now;
    ticks += 1;
  }, 1);
  last = performance.now();
  await work();
  maxGap = Math.max(maxGap, performance.now() - last);
  clearInterval(timer);
  return { maxGap, ticks };
};

describe('an investigator summary never holds the main thread', () => {
  test('2 MiB: max gap under 60 ms, where the synchronous door held the thread far longer', async () => {
    const big = bigText(2 * 1024 * 1024);
    const before = await timed(async () => await slicedRedaction().read(scope => scope.text(big)));
    const after = await timed(async () => await maskedSummary(slicedRedaction(), big));
    console.log(
      `summary 2 MiB: before max gap ${before.maxGap.toFixed(1)} ms; after max gap ${after.maxGap.toFixed(1)} ms, ${after.ticks} ticks`,
    );
    expect(before.maxGap).toBeGreaterThan(60);
    expect(after.ticks).toBeGreaterThan(20);
    expect(after.maxGap).toBeLessThan(60);
  }, 60_000);
});
