import { describe, expect, test } from 'bun:test';
import type { Redaction, RedactionScope } from '@ferretry/kernel/contract';
import { maskedText } from '../../daemon/lib/masked-text.ts';

/**
 * CORE-4c-6 (perf tier): an Accounts reply never holds the main thread. Cap (D): a command's stderr is cut at 16,385 bytes
 * (`secure-copy/service.ts:513`) but a 4-character value becomes a marker of up to 49 characters, so about 200,700
 * characters reach the mask; a rejected tool call echoes the caller's own key names, bounded only by the connector's 1 MiB body
 * (`connector/daemon/adapters/mcp/mcp-endpoint.ts:15`). The worst text here is 1 MiB. The stand-in Vault spends 50 ns per
 * character (the real keyed matcher on a flood of key prefixes, M) in one block by `text`, in 16 KiB pieces by `textAsync`.
 */
const SECRET = 'hunter2-accounts-secret';
const star = (text: string): string => text.split(SECRET).join('*'.repeat(SECRET.length));
const burn = (characters: number): void => {
  const until = performance.now() + (0.05 * characters) / 1000;
  while (performance.now() < until);
};
const standIn = (): Redaction => {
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
};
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

describe('an Accounts reply never holds the main thread', () => {
  test('1 MiB: max gap under 60 ms, where the synchronous text held the thread far longer', async () => {
    const size = 1024 * 1024;
    const big = `Unrecognized key: "${SECRET}" and its words\n`.repeat(Math.ceil(size / 40)).slice(0, size);
    const before = await timed(async () => await standIn().read(scope => scope.text(big)));
    const after = await timed(async () => await maskedText(standIn(), big));
    console.log(
      `accounts reply 1 MiB: before max gap ${before.maxGap.toFixed(1)} ms; after max gap ${after.maxGap.toFixed(1)} ms, ${after.ticks} ticks`,
    );
    expect(before.maxGap).toBeGreaterThan(40);
    expect(after.ticks).toBeGreaterThan(10);
    expect(after.maxGap).toBeLessThan(60);
  }, 60_000);
});
