import { describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { ContextEvent } from '@ferretry/plugin-conversation/contract';
import { ok } from '@ferretry/std';
import { CANONICAL_BYTES } from '../../../daemon/lib/context/call-accounting.ts';
import { FoldReads } from '../../../daemon/lib/context/fold-reads.ts';
import {
  emptyFold,
  type FerretFold,
  hasIncompleteUsage,
  WINDOW_BUCKET_MS,
} from '../../../daemon/lib/context/fold-state.ts';
import { foldEvents } from '../../../daemon/lib/context/turn-fold.ts';
import { CATALOG, T0, usage } from '../../support/context-fixtures.ts';

/** One line of a transcript as the numbers it states: request, second, input, cache read, cache write, output. */
type Row = readonly [number, number, number, number, number, number];

const line = (index: number, row: Row): ContextEvent =>
  usage(row[1], {
    messageId: `req-${String(row[0])}`,
    offset: index * 100,
    input: row[2],
    cacheRead: row[3],
    cacheWrite: row[4],
    cacheWrite5m: row[4],
    output: row[5],
    contextTokens: row[2] + row[3] + row[4],
  });

const events = (rows: readonly Row[]): ContextEvent[] => rows.map((row, index) => line(index, row));

/** Two lines per request, like a Claude transcript: the first has the output so far, the last the final output. The early peak is request 5. */
const twoLines = (requests: number): Row[] =>
  Array.from({ length: requests }, (_, i): Row[] => {
    const context = i === 5 ? 150_000 : 1_000 + i * 20;
    const write = i % 50 === 0 ? 500 : 0;
    return [
      [i, i * 60, 3, context, write, 10],
      [i, i * 60, 3, context, write, 10 + (i % 7)],
    ];
  }).flat();

const run = (rows: readonly Row[], fold: FerretFold = emptyFold()): FerretFold => {
  foldEvents(fold, events(rows), CATALOG);
  return fold;
};

/** The last line of each request wins: what a ledger kept by hand would say, with no fold in it. */
const lastLines = (rows: readonly Row[]): Row[] => [...new Map(rows.map(row => [row[0], row] as const)).values()];

const sum = (rows: readonly Row[], at: 2 | 3 | 4 | 5): number => rows.reduce((total, row) => total + row[at], 0);

/** The cost of one request read alone: no other record can have changed it. */
const costOf = (row: Row): number => run([row]).totals.costMicros;

/** A reader that serves the events in pages of whatever size it is asked, as the conversation read does. */
const readerOf = (all: readonly ContextEvent[], pageBytes: number) => {
  const stored: { fold?: FerretFold } = {};
  const reads = new FoldReads({
    events: async (_ferret, options) => {
      const from = options.from ?? 0;
      const first = from / 100;
      const count = Math.max(1, Math.floor((options.maxBytes ?? 1e9) / 100));
      const slice = all.slice(first, first + count);
      return ok({
        v: 1,
        file: 'f',
        from,
        end: (first + slice.length) * 100,
        size: all.length * 100,
        checkpoint: 'c',
        spendFromOffset: 0,
        events: slice,
      });
    },
    store: {
      read: async () => stored.fold,
      write: async (_id, fold) => {
        stored.fold = fold;
      },
    },
    nowMs: () => 0,
    yieldToLoop: async () => undefined,
    pageBytes,
  });
  return {
    stored,
    read: () => reads.read('long' as FerretId, CATALOG, false, { bytes: 1e12, deadline: 1 }),
  };
};

describe('a ferret with thousands of requests is counted to its end', () => {
  const rows = twoLines(3_000);
  const finals = lastLines(rows);

  test('calls, tokens and cost are exact and the read is whole', async () => {
    const { read, stored } = readerOf(events(rows), 20_000);
    const answer = await read();
    expect(answer.status).toBe('read');
    expect(answer.note).toBeUndefined();
    expect(stored.fold?.accountingOverflow).toBe(false);
    // The test only means something if records really were forgotten on the way.
    expect(stored.fold?.forgottenRequests).toBeGreaterThan(2_000);
    expect(answer.fold.totals).toMatchObject({
      calls: 3_000,
      inCache: sum(finals, 3),
      inNew: sum(finals, 2) + sum(finals, 4),
      out: sum(finals, 5),
      unpricedCalls: 0,
    });
    expect(answer.fold.totals.costMicros).toBe(finals.reduce((total, row) => total + costOf(row), 0));
  });

  test('the last day’s cells hold exactly what that day spent', () => {
    const fold = run(rows);
    const byBucket = new Map<number, { calls: number; micros: number }>();
    for (const row of finals) {
      const bucket = Math.floor((T0 + row[1] * 1_000) / WINDOW_BUCKET_MS) * WINDOW_BUCKET_MS;
      const cell = byBucket.get(bucket) ?? { calls: 0, micros: 0 };
      byBucket.set(bucket, { calls: cell.calls + 1, micros: cell.micros + costOf(row) });
    }
    const kept = new Map<number, { calls: number; micros: number }>();
    for (const [key, cell] of Object.entries(fold.windows)) {
      const bucket = Number(key.slice(0, key.indexOf('|')));
      const have = kept.get(bucket) ?? { calls: 0, micros: 0 };
      kept.set(bucket, { calls: have.calls + cell.calls, micros: have.micros + cell.micros });
    }
    const lastAt = T0 + 2_999 * 60_000;
    const dayStart = lastAt - 24 * 60 * 60_000;
    let counted = 0;
    for (const [bucket, expected] of byBucket) {
      if (bucket + WINDOW_BUCKET_MS <= dayStart) continue;
      expect(kept.get(bucket)).toEqual(expected);
      counted += expected.calls;
    }
    expect(counted).toBeGreaterThan(1_400);
    expect(windowCalls(fold)).toBe(3_000);
  });

  test('the curve, the peak and the first context still hold the early part', () => {
    const fold = run(rows);
    expect(fold.forgottenRequests).toBeGreaterThan(2_000);
    // Request 5 is long forgotten as a record, and is still the peak.
    expect(fold.peak?.tokens).toBe(150_003);
    expect(fold.firstContext).toBe(3 + 1_000 + 500);
    // The curve is thinned by merging neighbours into the larger size, so the early peak is still on it.
    expect(Math.max(...fold.growth.map(point => point[1]))).toBe(150_003);
    expect(fold.ctx).toBe(3 + 1_000 + 2_999 * 20);
  });

  test('a read in pages of random size is the same fold as a read in one go', () => {
    const whole = run(rows);
    let seed = 20_261_222;
    const next = (): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed;
    };
    const paged = emptyFold();
    const all = events(rows);
    for (let at = 0; at < all.length; ) {
      const size = 1 + (next() % 400);
      foldEvents(paged, all.slice(at, at + size), CATALOG);
      at += size;
    }
    expect(paged).toEqual(whole);
  });

  test('about a hundred records are kept, however long the ferret is', () => {
    const fold = run(rows);
    expect(Object.keys(fold.requests).length).toBeLessThan(130);
    expect(Object.keys(fold.requests).length).toBeGreaterThan(30);
    expect(fold.canonicalBytes).toBeLessThanOrEqual(CANONICAL_BYTES);
    expect(CANONICAL_BYTES).toBe(64 * 1024);
  });
});

const windowCalls = (fold: FerretFold): number => Object.values(fold.windows).reduce((n, cell) => n + cell.calls, 0);

describe('a repeated line at the border of forgetting', () => {
  /** Feeds the first line of each request until the first record is forgotten; returns how many were fed. */
  const untilForgetting = (fold: FerretFold): number => {
    let fed = 0;
    while (fold.forgottenRequests === 0) {
      foldEvents(fold, [line(fed, [fed, fed * 60, 3, 1_000 + fed * 20, 0, 10])], CATALOG);
      fed += 1;
    }
    return fed;
  };

  test('the request being written when records go is replaced by its next line, not added', () => {
    const fold = emptyFold();
    const fed = untilForgetting(fold);
    const newest = fed - 1;
    expect(fold.requests[`request:req-${String(newest)}`]).toBeDefined();
    const before = structuredClone(fold.totals);
    foldEvents(fold, [line(fed, [newest, newest * 60, 3, 1_000 + newest * 20, 0, 60])], CATALOG);
    expect(fold.totals.calls).toBe(before.calls);
    expect(fold.totals.out).toBe(before.out + 50);
  });

  test('the oldest record kept is replaced too; the one before it is gone and a new request', () => {
    const fold = emptyFold();
    const fed = untilForgetting(fold);
    const keys = Object.keys(fold.requests);
    const oldest = Number(keys[0]?.slice('request:req-'.length));
    expect(oldest).toBeGreaterThan(0);
    const before = structuredClone(fold.totals);
    foldEvents(fold, [line(fed, [oldest, oldest * 60, 3, 1_000 + oldest * 20, 0, 40])], CATALOG);
    expect(fold.totals.calls).toBe(before.calls);
    expect(fold.totals.out).toBe(before.out + 30);
  });

  test('DECLARED GAP: a repeat of a request already forgotten counts again', () => {
    // No real transcript did this (0 of 50,967 repeats had another request between the lines); the comment and the doc say so.
    const fold = emptyFold();
    const fed = untilForgetting(fold);
    expect(fold.requests['request:req-0']).toBeUndefined();
    const before = fold.totals.calls;
    foldEvents(fold, [line(fed, [0, 0, 3, 1_000, 0, 10])], CATALOG);
    expect(fold.totals.calls).toBe(before + 1);
  });

  test('a repeat that changes the context corrects the money and leaves the early curve as it was', () => {
    const fold = emptyFold();
    const fed = untilForgetting(fold);
    const newest = fed - 1;
    const growth = structuredClone(fold.growth);
    const peak = structuredClone(fold.peak);
    const before = structuredClone(fold.totals);
    foldEvents(fold, [line(fed, [newest, newest * 60, 3, 2_000 + newest * 20, 0, 10])], CATALOG);
    expect(fold.totals.calls).toBe(before.calls);
    expect(fold.totals.inCache).toBe(before.inCache + 1_000);
    expect(fold.growth).toEqual(growth);
    expect(fold.peak).toEqual(peak);
  });
});

describe('records forgotten never turn a floor into a whole', () => {
  /** A request that was read, and then repeated with a figure that cannot be trusted, followed by a long ferret. */
  const unreadableThenLong = (): ContextEvent[] => {
    const first = [
      usage(0, { messageId: 'u', offset: 0 }),
      usage(0, { messageId: 'u', offset: 100, cacheRead: undefined }),
    ];
    const later = events(twoLines(400)).map((event, index) => ({ ...event, offset: (index + 2) * 100 }));
    return [...first, ...later];
  };

  test('an unreadable request whose record is forgotten leaves the fold incomplete', () => {
    const fold = emptyFold();
    foldEvents(fold, unreadableThenLong().slice(0, 2), CATALOG);
    expect(hasIncompleteUsage(fold)).toBe(true);
    foldEvents(fold, unreadableThenLong().slice(2), CATALOG);
    expect(fold.requests['request:u']).toBeUndefined();
    expect(fold.forgottenRequests).toBeGreaterThan(0);
    expect(Object.values(fold.requests).some(call => call.uncertain)).toBe(false);
    expect(hasIncompleteUsage(fold)).toBe(true);
  });

  test('…and the reader says partial, not read', async () => {
    const { read, stored } = readerOf(unreadableThenLong(), 20_000);
    const answer = await read();
    expect(stored.fold?.requests['request:u']).toBeUndefined();
    expect(stored.fold?.incompleteUsage).toBe(true);
    expect(answer.status).toBe('partial');
  });
});

describe('one record bigger than the cap still overflows', () => {
  test('nothing is forgotten to make room that cannot be made', () => {
    const fold = run(twoLines(40));
    const keys = Object.keys(fold.requests);
    foldEvents(fold, [usage(9_000, { messageId: 'x'.repeat(CANONICAL_BYTES) })], CATALOG);
    expect(fold.accountingOverflow).toBe(true);
    expect(fold.forgottenRequests).toBe(0);
    expect(Object.keys(fold.requests)).toEqual(keys);
  });
});

describe('a real long ferret, as recorded', () => {
  test('its total is the sum of the last line of each request', async () => {
    // 1,984 lines of 1,325 requests of one real conversation: only numbers, ids replaced, order, repeats and times kept.
    const file = (await Bun.file(new URL('../../fixtures/long-ferret-shape.json', import.meta.url)).json()) as {
      rows: string;
    };
    const recorded = file.rows.split(';').map(text => text.split(',').map(Number) as unknown as Row);
    expect(recorded.length).toBe(1_984);
    const finals = lastLines(recorded);
    expect(finals.length).toBe(1_325);
    const { read, stored } = readerOf(events(recorded), 20_000);
    const answer = await read();
    expect(answer.status).toBe('read');
    expect(stored.fold?.accountingOverflow).toBe(false);
    expect(stored.fold?.forgottenRequests).toBeGreaterThan(1_000);
    expect(answer.fold.totals).toMatchObject({
      calls: finals.length,
      inCache: sum(finals, 3),
      inNew: sum(finals, 2) + sum(finals, 4),
      out: sum(finals, 5),
    });
    expect(answer.fold.totals.costMicros).toBe(finals.reduce((total, row) => total + costOf(row), 0));
  });
});

describe('the fold stays small however long the ferret is', () => {
  test('the size of the fold hardly grows from 1,000 to 20,000 requests', () => {
    const size = (requests: number): number => JSON.stringify(run(twoLines(requests))).length;
    const small = size(1_000);
    const large = size(20_000);
    // The cache lets a fold weigh 4 MiB at 4 bytes a character: a million characters. 40 long ferrets must fit 128 MiB.
    expect(large).toBeLessThan(1_000_000 / 4);
    expect(large).toBeLessThan(small * 2);
  });
});
