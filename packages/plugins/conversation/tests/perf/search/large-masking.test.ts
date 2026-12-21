import { describe, expect, test } from 'bun:test';
import type { Redaction, RedactionScope } from '@ferretry/kernel/contract';
import { workRedaction } from '../../../daemon/search/adapters/redaction.ts';
import { describeGaps, gapsOf, gapsOfRepeated, holdProblems } from '@ferretry/std/testing/gaps';

/**
 * CORE-4c-5: the work search's masking of a field never holds the main thread. Caps (D): a task's ask with its clarifications up
 * to 64 KiB + 128 x 64 KiB (`MAX_TASK_MESSAGE_LENGTH` board/contract/card-vocabulary.ts:5, `MAX_BOARD_CLARIFICATIONS`
 * board/contract/wire.ts:75), an ask's reply history 20 x 64,000 (core/asks/contract/snapshot/agenda.ts). The stand-in Vault
 * spends 50 ns per character (the real keyed matcher on a flood of key prefixes, M, `core/vault/tests/perf/.../async-masks.test.ts`)
 * in one block by `text`, in 16 KiB pieces by `textAsync`.
 */
const SECRET = 'hunter2-search-secret';
const COST_MS_PER_1000_CHARS = 0.05;
const star = (text: string): string => text.split(SECRET).join('*'.repeat(SECRET.length));
const burn = (characters: number): void => {
  const until = performance.now() + (COST_MS_PER_1000_CHARS * characters) / 1000;
  while (performance.now() < until);
};
const bigText = (size: number): string =>
  `quokka line of the clarification ${SECRET} and words\n`.repeat(Math.ceil(size / 52)).slice(0, size);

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

describe('the work search masks a large field without holding the main thread', () => {
  test('the adapter masks 2 MiB with a p90 gap under 60 ms, where the synchronous door held the thread far longer', async () => {
    const big = bigText(2 * 1024 * 1024);
    // The control: the synchronous door is ONE burn of ~100 ms by construction, so its worst gap is a floor, not a budget.
    const before = await gapsOf(async () => await slicedRedaction().read(scope => scope.text(big)));
    const beforeWorst = Math.max(...before.gaps);
    const after = await gapsOfRepeated(
      async () => await workRedaction(slicedRedaction()).batch(async scrub => await scrub(big)),
    );
    console.log(
      `search field 2 MiB: before worst gap ${beforeWorst.toFixed(1)} ms; after ${describeGaps(after.gaps, 60)}, ${after.ticks} ticks, ${after.runs} runs`,
    );
    expect(beforeWorst).toBeGreaterThan(60);
    expect(after.ticks).toBeGreaterThan(20);
    expect(holdProblems(after.gaps, 60)).toEqual([]);
  }, 60_000);
});
