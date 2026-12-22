import { describe, expect, test } from 'bun:test';
import type { TailRecord } from '@ferretry/core-ferrets/contract';
import { olderOf, OLDER_PAGE_BYTES, type OlderDeps, type StoredMasks } from '../../../daemon/lib/tail/older.ts';

/** The retained counter now measures the log-backed page the chat actually reads. Invented records only. */
const ANSWER_BUDGET_BYTES = 196_608;
/** Invented words contain no secrets; the separate masking suite exercises growing and clipped masks. */
const NO_MASKS: StoredMasks = { text: async text => text, heldBack: () => 0 };
const records = Array.from(
  { length: 300 },
  (_, index): TailRecord => ({
    recordId: `invented:${index + 1}`,
    version: { epoch: 1, seq: index + 1 },
    kind: index % 10 === 0 ? 'tool-result' : 'assistant-text',
    text: `Invented ${index}: ${'x'.repeat(30_000)}`,
  }),
);
const notAsked = async (): Promise<never> => {
  throw new Error('This counter only reads pages');
};
const deps: OlderDeps = {
  after: notAsked,
  around: notAsked,
  search: notAsked,
  record: notAsked,
  page: async (_ferret, before, max) => {
    const seq =
      before === undefined
        ? Infinity
        : 'recordId' in before
          ? (records.find(row => row.recordId === before.recordId)?.version.seq ?? 0)
          : before.seq;
    const page = records.filter(row => row.version.seq < seq).slice(-max);
    return {
      ok: true,
      value: {
        records: page,
        head: records.at(-1)!.version,
        below: (page[0]?.version.seq ?? 1) > 1 ? 'more' : 'start',
      },
    };
  },
};

describe('the conversation-log page wire budget', () => {
  test('the byte bound remains within the declared answer budget', () => {
    expect(OLDER_PAGE_BYTES).toBeLessThanOrEqual(ANSWER_BUDGET_BYTES);
  });
  test('a complete backward walk gives every record once, each answer within its byte budget', async () => {
    const ids: string[] = [];
    let before: { epoch: number; seq: number } | undefined;
    for (;;) {
      const answer = await olderOf(
        deps,
        'invented',
        { max: 50, ...(before === undefined ? {} : { before }) },
        NO_MASKS,
      );
      if (!answer.ok) throw new Error(answer.sentence);
      expect(Buffer.byteLength(JSON.stringify(answer.value))).toBeLessThanOrEqual(ANSWER_BUDGET_BYTES);
      ids.unshift(...answer.value.rows.map(row => String(row.id)));
      if (answer.value.below === 'start') break;
      if (answer.value.next === null) throw new Error('A continuing page must name its cursor');
      const [epoch, seq] = answer.value.next.split('.').map(Number);
      if (before?.seq === seq) throw new Error('The page must advance');
      before = { epoch: epoch!, seq: seq! };
    }
    expect(ids).toEqual(records.map(row => row.recordId));
    expect(new Set(ids).size).toBe(records.length);
  });
});
