import { describe, expect, test } from 'bun:test';
import type { Redaction, RedactionScope } from '@ferretry/kernel/contract';
import { describeGaps, gapsOf, gapsOfRepeated, holdProblems } from '@ferretry/std/testing/gaps';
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

describe('an Accounts reply never holds the main thread', () => {
  test('1 MiB: p99 gap under 60 ms, where the synchronous text held the thread far longer', async () => {
    const size = 1024 * 1024;
    const big = `Unrecognized key: "${SECRET}" and its words\n`.repeat(Math.ceil(size / 40)).slice(0, size);
    const before = await gapsOf(async () => await standIn().read(scope => scope.text(big)));
    const after = await gapsOfRepeated(async () => await maskedText(standIn(), big));
    const beforeWorst = Math.max(...before.gaps);
    console.log(
      `accounts reply 1 MiB: before worst gap ${beforeWorst.toFixed(1)} ms; after ${describeGaps(after.gaps, 60)}, ${after.ticks} ticks, ${after.runs} runs`,
    );
    expect(beforeWorst).toBeGreaterThan(40);
    expect(after.ticks).toBeGreaterThan(10);
    expect(holdProblems(after.gaps, 60)).toEqual([]);
  }, 60_000);
});
