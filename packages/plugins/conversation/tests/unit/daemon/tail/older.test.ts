import { describe, expect, test } from 'bun:test';
import type { TailOlderResult, TailPageView, TailRecordView } from '@ferretry/core-ferrets/contract';
import { jsonBytes, ROW_MAX_BYTES } from '../../../../daemon/lib/tail/rows.ts';
import {
  afterOf as maskedAfterOf,
  aroundOf as maskedAroundOf,
  OLDER_PAGE_BYTES,
  olderOf as maskedOlderOf,
  wholeOf as maskedWholeOf,
  type OlderDeps,
  type StoredMasks,
} from '../../../../daemon/lib/tail/older.ts';
import { record } from './support.ts';

/** No secret is known: these tests are about paging, and the masks have their own file (older-masked.test.ts). */
const NO_MASKS: StoredMasks = { text: async text => text, heldBack: () => 0 };
const olderOf = (deps: OlderDeps, ferret: string, query: Parameters<typeof maskedOlderOf>[2]) =>
  maskedOlderOf(deps, ferret, query, NO_MASKS);
const afterOf = (deps: OlderDeps, ferret: string, query: Parameters<typeof maskedAfterOf>[2]) =>
  maskedAfterOf(deps, ferret, query, NO_MASKS);
const aroundOf = (deps: OlderDeps, ferret: string, query: Parameters<typeof maskedAroundOf>[2]) =>
  maskedAroundOf(deps, ferret, query, NO_MASKS);
const wholeOf = (deps: OlderDeps, ferret: string, recordId: string) => maskedWholeOf(deps, ferret, recordId, NO_MASKS);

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
    after: async (_ferret, from, max) => {
      const at = 'recordId' in from ? all.find(item => item.recordId === from.recordId)?.version : from;
      if (at === undefined)
        return { ok: false, why: 'unknown-row', sentence: 'The conversation log does not hold that row.' };
      const later = all.filter(item => item.version.seq > at.seq);
      return {
        ok: true,
        value: {
          records: later.slice(0, max),
          above: later.length > max ? 'more' : 'head',
          head: { epoch: 1, seq: count },
        },
      };
    },
    search: async () => ({ ok: false, why: 'host-down', sentence: 'not asked' }),
    around: async (_ferret, place, before, after) => {
      if ('recordId' in place) return { ok: false, why: 'unknown-row', sentence: 'not asked' };
      const hit = all.find(item => place.offset === (item.version.seq - 1) * 100);
      if (hit === undefined)
        return { ok: false, why: 'unknown-place', sentence: 'This place is not in the conversation log.' };
      const low = Math.max(0, hit.version.seq - 1 - before);
      return {
        ok: true,
        value: {
          records: all.slice(low, hit.version.seq + after),
          hit: hit.recordId,
          below: low > 0 ? 'more' : 'start',
          above: hit.version.seq + after < count ? 'more' : 'head',
          head: { epoch: 1, seq: count },
        },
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
        row: {
          id: 'r1',
          version: { epoch: 1, seq: 1 },
          kind: 'tool-result',
          text: 'head…tail',
          clippedFrom: 90_000,
          failed: true,
        },
      },
    });
    const failed: TailOlderResult<never> = { ok: false, why: 'log-unreadable', sentence: 's' };
    expect(await wholeOf({ ...deps, record: async () => failed }, 'oak', 'r1')).toEqual(failed);
  });
});

describe('reading DOWN from a version', () => {
  test('rows after a version oldest first, the cursor of the newest, to the head without a double or a hole', async () => {
    const { deps } = log(120);
    const seen: unknown[] = [];
    let after: { epoch: number; seq: number } | undefined = { epoch: 1, seq: 0 };
    for (let pages = 0; pages < 10 && after !== undefined; pages += 1) {
      const answer = await afterOf(deps, 'oak', { after, max: 50 });
      if (!answer.ok) throw new Error(answer.sentence);
      seen.push(...seqs(answer.value.rows));
      const [epoch, seq] = (answer.value.next ?? '').split('.').map(Number);
      after = answer.value.above === 'more' ? { epoch: epoch ?? 0, seq: seq ?? 0 } : undefined;
    }
    expect(seen).toEqual(Array.from({ length: 120 }, (_, i) => `r${i + 1}`));
    const byId = await afterOf(deps, 'oak', { afterId: 'r118', max: 5 });
    expect(byId.ok && seqs(byId.value.rows)).toEqual(['r119', 'r120']);
    expect(byId.ok && byId.value).toMatchObject({ next: '1.120', above: 'head' });
    expect(await afterOf(deps, 'oak', { afterId: 'zz', max: 5 })).toMatchObject({ ok: false, why: 'unknown-row' });
    // No cursor reads from the very start of the log.
    const start = await afterOf(deps, 'oak', { max: 2 });
    expect(start.ok && seqs(start.value.rows)).toEqual(['r1', 'r2']);
  });

  test('a page cut to the budget keeps the OLDEST rows and says there is more above; nothing is lost', async () => {
    const { deps } = log(50, seq => record(seq, { text: 'x'.repeat(10_000) }));
    const first = await afterOf(deps, 'oak', { after: { epoch: 1, seq: 0 }, max: 50 });
    if (!first.ok) throw new Error(first.sentence);
    expect(first.value.rows.length).toBeLessThan(50);
    expect(first.value.rows[0]?.id).toBe('r1');
    expect(first.value.above).toBe('more');
    expect(jsonBytes(first.value.rows as never)).toBeLessThanOrEqual(OLDER_PAGE_BYTES);
    const [epoch, seq] = (first.value.next ?? '').split('.').map(Number);
    const second = await afterOf(deps, 'oak', { after: { epoch: epoch ?? 0, seq: seq ?? 0 }, max: 50 });
    expect(second.ok && second.value.rows[0]?.id).toBe(`r${(seq ?? 0) + 1}`);
  });

  test('an empty page has no cursor, and a failure is passed on whole', async () => {
    const { deps } = log(3);
    expect(await afterOf(deps, 'oak', { after: { epoch: 1, seq: 3 }, max: 5 })).toEqual({
      ok: true,
      value: { rows: [], next: null, above: 'head', head: { epoch: 1, seq: 3 } },
    });
    const down: TailOlderResult<never> = { ok: false, why: 'host-down', sentence: 'The Tail host is not answering.' };
    expect(await afterOf({ ...deps, after: async () => down }, 'oak', { after: { epoch: 1, seq: 1 }, max: 5 })).toEqual(
      down,
    );
  });
});

describe('the page AROUND a place', () => {
  const place = (offset: number) => ({ identity: 'a'.repeat(16), offset });

  test('the hit, its line and its neighbours, with the cursors of both ends', async () => {
    const { deps } = log(60);
    const answer = await aroundOf(deps, 'oak', { ...place(2_900), before: 3, after: 2 });
    if (!answer.ok) throw new Error(answer.sentence);
    expect(seqs(answer.value.rows)).toEqual(['r27', 'r28', 'r29', 'r30', 'r31', 'r32']);
    expect(answer.value).toMatchObject({
      hit: 'r30',
      first: '1.27',
      last: '1.32',
      below: 'more',
      above: 'more',
      head: { epoch: 1, seq: 60 },
    });
    expect(await aroundOf(deps, 'oak', { ...place(2_950), before: 3, after: 2 })).toMatchObject({
      ok: false,
      why: 'unknown-place',
    });
  });

  test('a page over the budget keeps the hit and its nearest neighbours: it grows outwards, one below then one above', async () => {
    const { deps } = log(41, seq => record(seq, { text: 'x'.repeat(12_000) }));
    const answer = await aroundOf(deps, 'oak', { ...place(2_000), before: 20, after: 20 });
    if (!answer.ok) throw new Error(answer.sentence);
    const ids = seqs(answer.value.rows) as string[];
    expect(ids).toContain('r21');
    expect(ids.length).toBeLessThan(41);
    expect(jsonBytes(answer.value.rows as never)).toBeLessThanOrEqual(OLDER_PAGE_BYTES);
    // Balanced around the hit: the sides differ by at most one row.
    const below = ids.indexOf('r21');
    expect(Math.abs(below - (ids.length - 1 - below))).toBeLessThanOrEqual(1);
    expect(answer.value).toMatchObject({ below: 'more', above: 'more' });
  });

  test('a row too big for its side stops that side only; the other side goes on', async () => {
    const { deps } = log(9, seq =>
      record(seq, { text: seq === 3 ? 'z'.repeat(ROW_MAX_BYTES * 20) : 'y'.repeat(30_000) }),
    );
    const answer = await aroundOf(deps, 'oak', { ...place(400), before: 3, after: 4 });
    expect(answer.ok && answer.value.rows.length).toBeGreaterThan(1);
  });

  test('a failure is passed on whole', async () => {
    const { deps } = log(3);
    const down: TailOlderResult<never> = { ok: false, why: 'host-busy', sentence: 'The Tail host is busy.' };
    expect(await aroundOf({ ...deps, around: async () => down }, 'oak', { ...place(0), before: 1, after: 1 })).toEqual(
      down,
    );
  });
});
