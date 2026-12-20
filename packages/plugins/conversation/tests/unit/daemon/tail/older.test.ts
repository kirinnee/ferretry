import { describe, expect, test } from 'bun:test';
import type { TailOlderResult, TailPageView, TailRecordView } from '@ferretry/core-ferrets/contract';
import { jsonBytes, ROW_MAX_BYTES } from '../../../../daemon/lib/tail/rows.ts';
import { OLDER_PAGE_BYTES, olderOf, wholeOf, type OlderDeps } from '../../../../daemon/lib/tail/older.ts';
import { record } from './support.ts';

const seqs = (rows: readonly { readonly [key: string]: unknown }[]): unknown[] => rows.map(row => row.id);

/** A log of `count` records of one ferret; `page` answers like the host: the newest `max` rows below a version, oldest first. */
function log(count: number, make = (seq: number) => record(seq)) {
  const all = Array.from({ length: count }, (_, i) => make(i + 1));
  const asked: { before: unknown; max: number }[] = [];
  const deps: OlderDeps = {
    page: async (_ferret, before, max) => {
      asked.push({ before, max });
      const at =
        before !== undefined && 'recordId' in before
          ? all.find(item => item.recordId === before.recordId)?.version
          : before;
      if (before !== undefined && at === undefined)
        return { ok: false, why: 'unknown-row', sentence: 'The conversation log does not hold that row.' };
      const below = all.filter(item => at === undefined || item.version.seq < at.seq);
      const records = below.slice(Math.max(0, below.length - max));
      const first = records[0]?.version.seq ?? 1;
      return {
        ok: true,
        value: { records, below: first > 1 ? 'more' : 'start', head: { epoch: 1, seq: count } } satisfies TailPageView,
      };
    },
    record: async (_ferret, id) => ({
      ok: true,
      value: { record: all.find(item => item.recordId === id) ?? null } satisfies TailRecordView,
    }),
  };
  return { deps, asked };
}

describe('older rows for the chat', () => {
  test('a page is rows oldest first with the cursor of its oldest row; the cursor walks back to the start without a double or a hole', async () => {
    const { deps } = log(120);
    const seen: unknown[] = [];
    let before: { epoch: number; seq: number } | undefined;
    for (let pages = 0; pages < 10; pages += 1) {
      const answer = await olderOf(deps, 'oak', { ...(before === undefined ? {} : { before }), max: 50 });
      if (!answer.ok) throw new Error(answer.sentence);
      seen.unshift(...seqs(answer.value.rows));
      expect(answer.value.head).toEqual({ epoch: 1, seq: 120 });
      if (answer.value.next === null) break;
      const [epoch, seq] = answer.value.next.split('.').map(Number);
      before = { epoch: epoch ?? 0, seq: seq ?? 0 };
      if (answer.value.below !== 'more') break;
    }
    expect(seen).toEqual(Array.from({ length: 120 }, (_, i) => `r${i + 1}`));
  });

  test('beforeId names a row the LOG looks up (not the window): the page ends at it; an id the log never held is unknown', async () => {
    const { deps, asked } = log(30);
    const answer = await olderOf(deps, 'oak', { beforeId: 'r27', max: 2 });
    expect(answer.ok && seqs(answer.value.rows)).toEqual(['r25', 'r26']);
    expect(asked.at(-1)).toEqual({ before: { recordId: 'r27' }, max: 2 });
    expect(await olderOf(deps, 'oak', { beforeId: 'r999', max: 2 })).toMatchObject({ ok: false, why: 'unknown-row' });
  });

  test('a page is cut to a byte budget from the NEWEST side: the cut rows come in the next page, never lost', async () => {
    const big = (seq: number) => record(seq, { text: 'x'.repeat(10_000) });
    const { deps } = log(50, big);
    const first = await olderOf(deps, 'oak', { max: 50 });
    if (!first.ok) throw new Error(first.sentence);
    expect(first.value.rows.length).toBeLessThan(50);
    expect(jsonBytes(first.value.rows as never)).toBeLessThanOrEqual(OLDER_PAGE_BYTES);
    expect(first.value.below).toBe('more');
    expect(first.value.rows.at(-1)?.id).toBe('r50');
    const [epoch, seq] = (first.value.next ?? '0.0').split('.').map(Number);
    const second = await olderOf(deps, 'oak', { before: { epoch: epoch ?? 0, seq: seq ?? 0 }, max: 50 });
    expect(second.ok && second.value.rows.at(-1)?.id).toBe(`r${(seq ?? 0) - 1}`);
  });

  test('the worst row, 16 KiB of words that all escape, still fits a page by itself, and a result is cut as in the window', async () => {
    const worst = (seq: number) => record(seq, { text: '"\\\n'.repeat(60_000) });
    const { deps } = log(3, worst);
    const answer = await olderOf(deps, 'oak', { max: 50 });
    if (!answer.ok) throw new Error(answer.sentence);
    expect(answer.value.rows.length).toBeGreaterThan(0);
    for (const row of answer.value.rows) expect(jsonBytes(row)).toBeLessThanOrEqual(ROW_MAX_BYTES);
    expect(jsonBytes(answer.value.rows as never)).toBeLessThanOrEqual(OLDER_PAGE_BYTES);
  });

  test('an empty page has no cursor; the sentence of a failure is passed on whole, with its word', async () => {
    const empty: OlderDeps = {
      ...log(0).deps,
      page: async () => ({ ok: true, value: { records: [], below: 'start', head: null } }),
    };
    expect(await olderOf(empty, 'oak', { max: 5 })).toEqual({
      ok: true,
      value: { rows: [], next: null, below: 'start', head: null },
    });
    const down: TailOlderResult<never> = { ok: false, why: 'host-down', sentence: 'The Tail host is not answering.' };
    expect(await olderOf({ ...empty, page: async () => down }, 'oak', { max: 5 })).toEqual(down);
  });

  test('a whole record: its words whole, a cut one says so, an id never stored says so, a failure is passed on', async () => {
    const { deps } = log(3, seq => record(seq, { text: 'a'.repeat(40_000) }));
    const found = await wholeOf(deps, 'oak', 'r2');
    expect(found.ok && found.value).toMatchObject({
      row: { id: 'r2', kind: 'assistant-text', text: 'a'.repeat(40_000) },
    });
    expect(await wholeOf(deps, 'oak', 'zz')).toMatchObject({ ok: false, why: 'unknown-row' });
    expect(await wholeOf(deps, 'oak', 'zz')).toMatchObject({ sentence: expect.stringContaining('does not hold') });
    const cut: OlderDeps = {
      ...deps,
      record: async () => ({
        ok: true,
        value: { record: record(1, { kind: 'tool-result', text: 'head…tail', clipped: 90_000, failed: true }) },
      }),
    };
    expect(await wholeOf(cut, 'oak', 'r1')).toEqual({
      ok: true,
      value: {
        row: { id: 'r1', kind: 'tool-result', text: 'head…tail', clippedFrom: 90_000, failed: true, version: '1.1' },
      },
    });
    const failed: TailOlderResult<never> = { ok: false, why: 'log-unreadable', sentence: 's' };
    expect(await wholeOf({ ...deps, record: async () => failed }, 'oak', 'r1')).toEqual(failed);
  });
});
