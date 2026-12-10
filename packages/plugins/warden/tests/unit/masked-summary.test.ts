import { describe, expect, test } from 'bun:test';
import type { Redaction, RedactionScope } from '@ferretry/kernel/contract';
import { maskedSummary } from '../../daemon/lib/masked-summary.ts';

/**
 * CORE-4c-5: an investigator's `summary.md` (a `signal done` message, D: 48,933,548 bytes, `core/ferrets/daemon/lib/http/body.ts`
 * MAX_REQUEST_BODY_BYTES; no schema cap at `lib/protocol/session.ts:659`) is masked through the sliced `textAsync`. The
 * stand-in Vault has both doors and records which one is asked (the timing is `tests/perf/masked-summary.test.ts`).
 */
const SECRET = 'hunter2-warden-secret';
const star = (text: string): string => text.split(SECRET).join('*'.repeat(SECRET.length));
const bigText = (size: number): string =>
  `a line of the report ${SECRET} and its words\n`.repeat(Math.ceil(size / 45)).slice(0, size);

function slicedRedaction(calls: { sync: number[]; sliced: number[] }): Redaction {
  const scope: RedactionScope = {
    text: text => {
      calls.sync.push(text.length);
      return star(text);
    },
    textAsync: async text => {
      calls.sliced.push(text.length);
      for (let at = 0; at < text.length; at += 16_384) {
        await new Promise(resolve => setImmediate(resolve));
      }
      return star(text);
    },
    cells: grid => grid,
    lines: lines => lines.map(star),
  };
  return { read: async fn => await fn(scope) };
}

describe('an investigator summary is masked through the sliced door', () => {
  test('the same masks as the synchronous door, and the sync door is not asked', async () => {
    const big = bigText(300_000);
    const calls = { sync: [] as number[], sliced: [] as number[] };
    const masked = await maskedSummary(slicedRedaction(calls), big);
    expect(masked).toBe(star(big));
    expect(masked).not.toContain(SECRET);
    expect(calls.sync).toEqual([]);
    expect(calls.sliced).toEqual([300_000]);
  });

  test('a scope with no textAsync answers text, and a failing redaction rejects (nothing is filed unmasked)', async () => {
    const plain: Redaction = { read: async fn => await fn({ text: star } as RedactionScope) };
    expect(await maskedSummary(plain, `x ${SECRET}`)).toBe(`x ${star(SECRET)}`);
    const failing: Redaction = {
      read: async () => {
        throw new Error('the vault is unavailable');
      },
    };
    await expect(maskedSummary(failing, 'x')).rejects.toThrow('the vault is unavailable');
  });
});
