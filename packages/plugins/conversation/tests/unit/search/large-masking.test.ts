import { describe, expect, test } from 'bun:test';
import type { Redaction, RedactionScope } from '@ferretry/kernel/contract';
import { workRedaction } from '../../../daemon/search/adapters/redaction.ts';
import { WorkSearchService } from '../../../daemon/search/lib/service.ts';
import { FakeRedaction, FakeSource, NOW_MS, query, taskWork } from '../../support/work.ts';

/**
 * CORE-4c-5: the work search masks every field of a piece of work through the sliced `textAsync`, so a task's ask with its
 * clarifications (up to 64 KiB + 128 x 64 KiB, D: `MAX_TASK_MESSAGE_LENGTH` board/contract/card-vocabulary.ts:5, `MAX_BOARD_CLARIFICATIONS`
 * board/contract/wire.ts:75) or an ask's reply history (20 x 64,000, core/asks/contract/snapshot/agenda.ts) is masked through the
 * sliced door. The stand-in Vault has both doors and records which one is asked (the timing is
 * `tests/perf/search/large-masking.test.ts`).
 */
const SECRET = 'hunter2-search-secret';
const star = (text: string): string => text.split(SECRET).join('*'.repeat(SECRET.length));
const bigText = (size: number): string =>
  `quokka line of the clarification ${SECRET} and words\n`.repeat(Math.ceil(size / 52)).slice(0, size);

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

describe('the work search masks a large field through the sliced door', () => {
  test('a task with a 300,000-character ask: indexed and answered like the synchronous path, a secret never indexed, nothing synchronous asked of the large text', async () => {
    const big = bigText(300_000);
    const work = taskWork({ id: 'F1', title: 'Relay carrier', fields: { ask: big } });
    const calls = { sync: [] as number[], sliced: [] as number[] };
    const sliced = new WorkSearchService({
      sources: [new FakeSource('cards', [work], true)],
      redaction: workRedaction(slicedRedaction(calls)),
      now: () => NOW_MS,
      warn: () => {},
    });
    const oracle = new FakeRedaction();
    oracle.values = [SECRET];
    const synchronous = new WorkSearchService({
      sources: [new FakeSource('cards', [work], true)],
      redaction: oracle,
      now: () => NOW_MS,
      warn: () => {},
    });

    for (const q of ['quokka', 'relay', SECRET, 'clarification']) {
      const got = await sliced.search(query(q, { all: true }));
      const want = await synchronous.search(query(q, { all: true }));
      expect(got.hits.map(hit => [hit.id, hit.match.field])).toEqual(want.hits.map(hit => [hit.id, hit.match.field]));
      expect(got.total).toBe(want.total);
    }
    expect((await sliced.search(query(SECRET, { all: true }))).total).toBe(0);
    expect(calls.sync.filter(size => size > 64 * 1024)).toEqual([]);
    expect(calls.sliced).toContain(300_000);
  }, 60_000);

  test('a scope with no textAsync answers text, as it always did, and a failing redaction refuses', async () => {
    const plain: Redaction = { read: async fn => await fn({ text: (text: string) => star(text) } as RedactionScope) };
    expect(await workRedaction(plain).batch(async scrub => await scrub(`x ${SECRET}`))).toBe(`x ${star(SECRET)}`);
    const failing: Redaction = {
      read: async () => {
        throw new Error('the vault is unavailable');
      },
    };
    await expect(workRedaction(failing).batch(async scrub => await scrub('x'))).rejects.toThrow(
      'the vault is unavailable',
    );
  });
});
