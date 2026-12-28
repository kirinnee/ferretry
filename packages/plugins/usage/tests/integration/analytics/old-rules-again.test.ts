import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, it } from 'bun:test';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SqliteHandle } from '@ferretry/kernel/contract';
import { openAnalyticsIndexStore } from '../../../daemon/adapters/analytics/sqlite-analytics-store.ts';
import { AnalyticsIngestionService, type AnalyticsIngestCandidate } from '../../../daemon/lib/analytics/ingestion.ts';
import type { AnalyticsPricingRate } from '../../../daemon/lib/analytics/pricing.ts';
import { queryAnalyticsRecords } from '../../../daemon/lib/analytics/results.ts';
import { foldFromSpend, type WholeSpend } from '../../../daemon/lib/analytics/spend-fold.ts';
import { spentToday } from '../../../daemon/lib/analytics/spent-today.ts';

/**
 * Rows counted by the OLD rules (no `r2:` stamp on the signature: every row a build before 2026-12-23 wrote) are never
 * dropped or emptied. They are read again through Context's fold, newest first; until they are, the status says how many
 * are not counted again; a transcript that is gone leaves the old row as it was, marked, never deleted, never 0.
 */

const RATES: readonly AnalyticsPricingRate[] = [];
const candidate = (id: string, finished: string): AnalyticsIngestCandidate => ({
  id,
  agent: 'claude',
  selectedModel: 'claude-opus-5',
  contextWindow: null,
  harness: 'claude',
  mode: 'auto',
  label: null,
  cwd: '/work',
  parent: null,
  createdAt: '2026-12-20T00:00:00.000Z',
  startedAt: '2026-12-20T00:00:00.000Z',
  finishedAt: finished,
  status: 'completed',
  firstOutputAt: null,
  turns: 1,
  contextEndPercent: 40,
});

// The right figures of the made-up session: 2 requests of 2 lines each, one prompt.
const RIGHT: WholeSpend = {
  model: 'claude-opus-5',
  spend: {
    status: 'read',
    turns: 1,
    calls: 2,
    inputTokens: 4_300,
    cachedInputTokens: 1_000,
    cacheWriteInputTokens: 3_000,
    outputTokens: 500,
    cost: { usdMicros: 41_250, unpricedCalls: 0 },
  },
};

const databases = new Set<Database>();
const handleOver = (database: Database): SqliteHandle => ({
  query: <Row>(sql: string, params: readonly unknown[] = []) =>
    database.query(sql).all(...(params as never[])) as Row[],
  run: (sql, params = []) => ({ changes: database.query(sql).run(...(params as never[])).changes }),
  transaction: fn => database.transaction(fn)(),
  close: () => database.close(),
});
const directories = new Set<string>();
afterEach(async () => {
  for (const database of databases) database.close();
  databases.clear();
  for (const directory of directories) await rm(directory, { recursive: true, force: true });
  directories.clear();
});

const world = (
  database: Database,
  parts: {
    listed: readonly AnalyticsIngestCandidate[];
    archived?: readonly string[];
    /** The archived ferrets cannot be read back (their folders are there, the read answers nothing). */
    archiveUnread?: true;
    /** An archived record comes back without the instant its ferret ended at, so the gate refuses it. */
    archiveUnfinished?: true;
    /** Which of the ferrets in neither list are really gone (the source cannot tell, when absent). */
    gone?: (ids: readonly string[]) => readonly string[] | undefined;
    /** How many rows one pass reads (all, when absent). */
    readsPerPass?: number;
    /** The clock of the passes (the day after, when absent). */
    now?: () => string;
    /** What a pass asks for after it, in milliseconds. */
    nudge?: (delayMs: number) => void;
    /** The signature moves with the price list. */
    prices?: () => readonly AnalyticsPricingRate[];
    spend: (id: string) => WholeSpend | undefined | Promise<WholeSpend>;
  },
) => {
  const opened = openAnalyticsIndexStore(handleOver(database));
  const read: string[] = [];
  const folded: string[] = [];
  const service = new AnalyticsIngestionService({
    candidates: {
      listCandidates: async () => parts.listed,
      archived: () => parts.archived ?? [],
      candidate: async id => {
        read.push(id);
        if (parts.archiveUnread === true) return undefined;
        const found = candidate(id, '2026-12-20T01:00:00.000Z');
        return parts.archiveUnfinished === true ? { ...found, finishedAt: null } : found;
      },
      ...(parts.gone === undefined ? {} : { gone: async (ids: readonly string[]) => parts.gone?.(ids) }),
    },
    folds: {
      foldFor: async (id, aliasGroups) => {
        folded.push(id);
        return foldFromSpend(await parts.spend(id), aliasGroups);
      },
    },
    store: opened.store,
    pricing: async () => parts.prices?.() ?? RATES,
    clock: { now: parts.now ?? (() => '2026-12-23T00:00:00.000Z') },
    concurrency: 1,
    ...(parts.nudge === undefined ? {} : { trigger: { nudge: parts.nudge } }),
    ...(parts.readsPerPass === undefined ? {} : { readsPerPass: parts.readsPerPass }),
    rebuildRequired: opened.rebuildRequired,
  });
  return { ...opened, service, read, folded };
};

/** What a build before the stamp wrote: the same rows with the bare-hash signature (the `r2:` stamp taken off). */
const asOldBuildWrote = (database: Database): void => {
  database.exec("UPDATE analytics_sessions SET signature = substr(signature, 4) WHERE signature LIKE 'r2:%'");
};

const seeded = async (): Promise<Database> => {
  const database = new Database(':memory:', { create: true, strict: true });
  databases.add(database);
  const first = world(database, {
    listed: [candidate('old-1', '2026-12-20T01:00:00.000Z'), candidate('old-2', '2026-12-20T02:00:00.000Z')],
    spend: () => ({ ...RIGHT, spend: { ...RIGHT.spend, outputTokens: 1 } as WholeSpend['spend'] }),
  });
  await first.service.ingest();
  asOldBuildWrote(database);
  return database;
};

describe('rows counted by the old rules', () => {
  it('keep every row when the index is opened, and the status says how many are not counted again', async () => {
    const database = await seeded();
    const reopened = world(database, { listed: [], archived: ['old-1', 'old-2'], spend: () => undefined });
    expect(reopened.rebuildRequired).toBe(false);
    expect(
      reopened.store
        .rows()
        .map(row => row.raw.id)
        .toSorted(),
    ).toEqual(['old-1', 'old-2']);
    expect(reopened.service.read().status.notCountedAgain).toBe(2);
  });

  it('are counted again from the fold, replacing the old figures, until none is left', async () => {
    const database = await seeded();
    const again = world(database, {
      listed: [candidate('old-1', '2026-12-20T01:00:00.000Z'), candidate('old-2', '2026-12-20T02:00:00.000Z')],
      spend: () => RIGHT,
    });
    await again.service.ingest();
    const rows = again.store.rows();
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.raw).toMatchObject({
        inputTokens: 300,
        cachedInputTokens: 1_000,
        cacheWriteInputTokens: 3_000,
        outputTokens: 500,
        tokens: 4_800,
        turns: 1,
        equivalentApiCostUsdMicros: 41_250,
      });
      expect(row.signature.startsWith('r2:')).toBe(true);
    }
    expect(again.service.read().status.notCountedAgain).toBe(0);
  });

  it('stay as they were, marked and never 0, when the transcript is gone', async () => {
    const database = await seeded();
    const before = world(database, { listed: [], archived: ['old-1', 'old-2'], spend: () => undefined }).store.rows();
    const gone = world(database, {
      listed: [candidate('old-1', '2026-12-20T01:00:00.000Z'), candidate('old-2', '2026-12-20T02:00:00.000Z')],
      spend: () => ({ spend: { status: 'unreadable', note: 'the transcript is gone' }, model: undefined }),
    });
    await gone.service.ingest();
    const after = gone.store.rows();
    expect(after.map(row => row.raw)).toEqual(before.map(row => row.raw));
    expect(after.every(row => row.usageRefusal === null && row.raw.tokens !== null && row.raw.tokens > 0)).toBe(true);
    expect(gone.service.read().status.notCountedAgain).toBe(2);
    // They were tried: nothing waits, so no page says that the numbers will still change.
    const { rows, status, now } = gone.service.read();
    const scope = queryAnalyticsRecords(rows, '{}', { index: status, now, timeZone: 'UTC' }).scope;
    expect(scope).toMatchObject({ countedOldWay: 2, oldWayKept: 2 });
  });

  it('of an archived ferret that cannot be read back are tried once and then keep their count, they do not wait for ever', async () => {
    const database = await seeded();
    const unread = world(database, {
      listed: [],
      archived: ['old-1', 'old-2'],
      archiveUnread: true,
      spend: () => RIGHT,
    });
    const kept = (): (boolean | undefined)[] => unread.service.read().rows.map(row => row.keepsOldPrice);
    expect(kept()).toEqual([undefined, undefined]);
    await unread.service.ingest();
    expect(kept()).toEqual([true, true]);
    expect(unread.store.rows()).toHaveLength(2);
  });

  for (const [why, parts] of [
    ['whose record does not say when it ended', { archived: ['old-1', 'old-2'], archiveUnfinished: true }],
    ['in neither list whose folder is not known to be gone', { gone: () => [] }],
  ] as const)
    it(`of a ferret ${why} are kept and say so, they do not wait for ever`, async () => {
      const database = await seeded();
      const w = world(database, { listed: [], ...parts, spend: () => RIGHT });
      const before = w.store.rows();
      await w.service.ingest();
      expect(w.store.rows()).toEqual(before);
      expect(w.service.read().rows.map(row => row.keepsOldPrice)).toEqual([true, true]);
    });

  it('of an archived ferret are counted again through the archive read, and the ferret is not listed', async () => {
    const database = await seeded();
    const archived = world(database, { listed: [], archived: ['old-1', 'old-2'], spend: () => RIGHT });
    await archived.service.ingest();
    expect(archived.read.toSorted()).toEqual(['old-1', 'old-2']);
    expect(archived.store.rows().every(row => row.signature.startsWith('r2:') && row.raw.outputTokens === 500)).toBe(
      true,
    );
    expect(archived.service.read().status.notCountedAgain).toBe(0);
  });
});

/** What the fold says once the price list has lost the session's model, or one of its two. */
const without = (usdMicros: number, unpricedCalls: number): WholeSpend => ({
  model: usdMicros === 0 ? 'claude-opus-5' : undefined,
  spend: {
    ...RIGHT.spend,
    cost: { usdMicros, unpricedCalls, why: 'no price for claude-opus-5 in the rate catalog at that time' },
  } as WholeSpend['spend'],
});
const BOTH = [candidate('old-1', '2026-12-20T01:00:00.000Z'), candidate('old-2', '2026-12-20T02:00:00.000Z')];
/** Any rate: only that the list is another one matters (the ingest signature carries its fingerprint). */
const ANOTHER_LIST: readonly AnalyticsPricingRate[] = [
  {
    pricingKey: 'invented:other@2026-01-01',
    modelId: 'invented-other',
    aliases: [],
    provider: 'anthropic',
    currency: 'USD',
    rates: {
      input: 1,
      output: 1,
      cachedInput: 1,
      cacheWrite: 1,
      cacheWrite5m: null,
      cacheWrite1h: null,
      reasoning: null,
      image: null,
      tool: null,
    },
    source: { kind: 'manual' },
    validFrom: '2026-01-01T00:00:00.000Z',
    validThrough: null,
    verifiedAt: '2026-01-01T00:00:00.000Z',
    lastSyncedAt: null,
  } as AnalyticsPricingRate,
];

describe('a stored cost is never replaced by less than it says because a price is missing', () => {
  for (const [stamp, change] of [
    ['counted the old way', 'SELECT 1'],
    ['carried from schema 4', "UPDATE analytics_sessions SET signature = 'carried-from-4:' || signature"],
  ] as const)
    for (const [lost, spend] of [
      ['its only model left the list', without(0, 2)],
      ['one of its two models left the list', without(1_000, 1)],
    ] as const)
      for (const place of ['archived', 'listed'] as const)
        it(`${stamp}, ${place}, ${lost}: the whole row stays, marked, and is counted anew the day the price is back`, async () => {
          const database = await seeded();
          database.exec(change);
          let now = '2026-12-23T00:00:00.000Z';
          let answer = spend;
          let prices = RATES;
          const w = world(database, {
            listed: place === 'listed' ? BOTH : [],
            archived: place === 'archived' ? ['old-1', 'old-2'] : [],
            now: () => now,
            prices: () => prices,
            spend: () => answer,
          });
          const before = w.store.rows();
          expect(before.map(row => row.raw.equivalentApiCostUsdMicros)).toEqual([41_250, 41_250]);
          await w.service.ingest();
          expect(w.store.rows()).toEqual(before);
          for (const row of w.service.read().rows)
            expect(row).toMatchObject({
              countedOldWay: true,
              keepsOldPrice: true,
              keptForPrice: 'claude-opus-5',
              equivalentApiCostUsdMicros: 41_250,
            });
          // The price is back: the list is another one, so the row is read again and is counted by the rules of today.
          answer = RIGHT;
          prices = ANOTHER_LIST;
          now = '2026-12-24T01:00:00.000Z';
          await w.service.ingest();
          for (const row of w.service.read().rows) {
            expect(row).toMatchObject({ tokens: 4_800, equivalentApiCostUsdMicros: 41_250 });
            expect(row.countedOldWay).toBeUndefined();
            expect([row.keepsOldPrice, row.keptForPrice]).toEqual([undefined, undefined]);
          }
        });

  it('a row that says $0 (a free model) has no amount to lose: it is counted anew and holds no older count', async () => {
    const database = await seeded();
    database.exec('UPDATE analytics_sessions SET equivalent_api_cost_usd_micros = 0');
    const w = world(database, { listed: BOTH, spend: () => without(0, 2) });
    await w.service.ingest();
    for (const row of w.service.read().rows) {
      expect(row).toMatchObject({ tokens: 4_800, equivalentApiCostUsdMicros: null });
      expect(row.keepsOldPrice).toBeUndefined();
      expect(row.countedOldWay).toBeUndefined();
    }
  });

  it('an archived ferret whose row is kept has its conversation read once, not every day', async () => {
    const database = await seeded();
    let day = 23;
    let folds = 0;
    const w = world(database, {
      listed: [],
      archived: ['old-1', 'old-2'],
      now: () => `2026-12-${String(day)}T00:00:00.000Z`,
      spend: () => {
        folds += 1;
        return without(0, 2);
      },
    });
    for (; day < 31; day += 1) await w.service.ingest();
    expect(folds).toBe(2);
    expect(w.service.read().rows.every(row => row.keepsOldPrice === true)).toBe(true);
  });

  for (const place of ['listed', 'archived'] as const) {
    /** An index of a build before, whose two rows hold `tokens` and `dollars`, read again: the conversation is whole and has no usage. */
    const errorsOnly = async (tokens: number, dollars: number | null) => {
      const database = await seeded();
      database
        .query(
          `UPDATE analytics_sessions SET tokens = ?1, input_tokens = ?1, cached_input_tokens = 0, cache_write_input_tokens = 0,
           output_tokens = 0, equivalent_api_cost_usd_micros = ?2`,
        )
        .run(tokens, dollars);
      const w = world(database, {
        listed: place === 'listed' ? BOTH : [],
        archived: place === 'archived' ? ['old-1', 'old-2'] : [],
        spend: () => ({
          ...RIGHT,
          spend: {
            ...{ status: 'read', turns: 1, calls: 0, inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0 },
            ...{ outputTokens: 0, cost: { usdMicros: 0, unpricedCalls: 0 } },
          },
        }),
      });
      const before = w.store.rows().map(row => row.raw);
      await w.service.ingest();
      const { rows, status, now } = w.service.read();
      const { scope } = queryAnalyticsRecords(rows, '{}', { index: status, now, timeZone: 'UTC' });
      return { w, before, rows, status, scope };
    };

    for (const dollars of [null, 0])
      it(`${place}, only error answers (0 tokens, ${dollars === null ? 'no cost' : '$0'}): counted anew as "no usage", and nothing says older count`, async () => {
        const { rows, status, scope } = await errorsOnly(0, dollars);
        expect(rows).toHaveLength(2);
        for (const row of rows) {
          expect(row).toMatchObject({ tokens: null, equivalentApiCostUsdMicros: null, costGap: 'no_usage_evidence' });
          expect([row.countedOldWay, row.keepsOldPrice, row.atLeast]).toEqual([undefined, undefined, undefined]);
        }
        expect(status.notCountedAgain).toBe(0);
        expect([scope.countedOldWay ?? 0, scope.oldWayKept ?? 0, scope.keepsOldPrice ?? 0]).toEqual([0, 0, 0]);
      });

    for (const [holds, tokens, dollars] of [
      ['tokens', 4_301, null],
      ['dollars', 0, 41_250],
    ] as const)
      it(`${place}, a row that holds ${holds} is never given up for a read that finds no usage`, async () => {
        const { w, before, scope } = await errorsOnly(tokens, dollars);
        expect(w.store.rows().map(row => row.raw)).toEqual(before);
        expect(scope).toMatchObject({ countedOldWay: 2, oldWayKept: 2 });
      });
  }

  /** Passes a quarter hour apart from midnight on, over archived ferrets whose rows are kept. */
  const quarters = (database: Database, archived: readonly string[], first: WholeSpend) => {
    const state = { atMs: Date.parse('2026-12-23T00:00:00.000Z'), answer: first, prices: RATES };
    const nudges: number[] = [];
    const w = world(database, {
      listed: [],
      archived,
      now: () => new Date(state.atMs).toISOString(),
      prices: () => state.prices,
      nudge: delayMs => nudges.push(delayMs),
      spend: () => state.answer,
    });
    const pass = async (laterMs: number): Promise<number> => {
      state.atMs += laterMs;
      const before = w.read.length;
      await w.service.ingest();
      return w.read.length - before;
    };
    return { ...w, state, nudges, pass };
  };
  const QUARTER = 15 * 60_000;

  it('an archived ferret that waits for a price is counted at the first pass after the price is back, however often the index looked before', async () => {
    const w = quarters(await seeded(), ['old-1', 'old-2'], without(0, 2));
    // Its older count stays because a price is missing: that is no failed read, so nothing looks at it again while the list is the same.
    expect([await w.pass(0), await w.pass(QUARTER), await w.pass(QUARTER), await w.pass(QUARTER)]).toEqual([
      2, 0, 0, 0,
    ]);
    // Another price comes, not the one that is missing: looked at once, and it waits on.
    w.state.prices = ANOTHER_LIST;
    expect([await w.pass(60_000), await w.pass(QUARTER), await w.pass(QUARTER)]).toEqual([2, 0, 0]);
    expect(w.service.read().rows.every(row => row.keepsOldPrice === true)).toBe(true);
    // The missing price is back. One minute later, not a quarter hour and not a day.
    w.state.prices = [];
    w.state.answer = RIGHT;
    expect(await w.pass(60_000)).toBe(2);
    for (const row of w.service.read().rows) {
      expect(row).toMatchObject({ tokens: 4_800, equivalentApiCostUsdMicros: 41_250 });
      expect([row.countedOldWay, row.keepsOldPrice]).toEqual([undefined, undefined]);
    }
    expect(await w.pass(QUARTER)).toBe(0);
  });

  it('says that a price ends the question only where the lost price alone keeps the older count', async () => {
    const database = await seeded();
    const gone: WholeSpend = { spend: { status: 'unreadable', note: 'the transcript is gone' }, model: undefined };
    // Read to its end, but some use may be missing: a price would not make its count whole.
    const short = {
      ...without(1_000, 1),
      toEnd: true as const,
      spend: { ...without(1_000, 1).spend, status: 'partial', note: 'one record could not be read' },
    } as WholeSpend;
    const said = async (first: WholeSpend, second: WholeSpend) => {
      const w = world(database, { listed: BOTH, spend: id => (id === 'old-1' ? first : second) });
      await w.service.ingest();
      const { rows } = w.service.read();
      const day = spentToday(rows, { tz: 'UTC' }, '2026-12-20T12:00:00.000Z');
      if ('unknown' in day) throw new Error(day.unknown);
      expect(day.unpriced).toBe(2);
      expect(rows.every(row => row.countedOldWay === true && row.keepsOldPrice === true)).toBe(true);
      return [
        day.onlyPricesMissing === true,
        ...rows.toSorted((a, b) => a.id.localeCompare(b.id)).map(row => row.keptForPrice),
      ];
    };
    const lost = without(0, 2);
    expect(await said(lost, lost)).toEqual([true, 'claude-opus-5', 'claude-opus-5']);
    expect(await said(lost, gone)).toEqual([false, 'claude-opus-5', undefined]);
    expect(await said(gone, gone)).toEqual([false, undefined, undefined]);
    expect(await said(short, lost)).toEqual([false, undefined, 'claude-opus-5']);
  });

  it('an archived ferret whose conversation cannot be read is not read again because a price changed: it waits its time', async () => {
    const w = quarters(await seeded(), ['old-1', 'old-2'], {
      spend: { status: 'unreadable', note: 'the transcript is gone' },
      model: undefined,
    });
    expect(await w.pass(0)).toBe(2);
    w.state.prices = ANOTHER_LIST;
    expect(await w.pass(60_000)).toBe(0);
    expect(await w.pass(QUARTER)).toBe(2);
  });

  it('a hundred archived ferrets that wait for a price ask for the next pass until the last one is counted', async () => {
    const database = new Database(':memory:', { create: true, strict: true });
    databases.add(database);
    const ids = Array.from({ length: 100 }, (_, index) => `old-${String(index)}`);
    await world(database, {
      listed: ids.map(id => candidate(id, '2026-12-20T01:00:00.000Z')),
      spend: () => RIGHT,
    }).service.ingest();
    asOldBuildWrote(database);
    const w = quarters(database, ids, without(0, 2));
    expect([await w.pass(0), await w.pass(60_000), await w.pass(60_000), await w.pass(60_000)]).toEqual([48, 48, 4, 0]);
    expect(w.nudges.splice(0)).toEqual([60_000, 60_000]);
    w.state.prices = ANOTHER_LIST;
    w.state.answer = RIGHT;
    expect([await w.pass(60_000), await w.pass(60_000), await w.pass(60_000), await w.pass(60_000)]).toEqual([
      48, 48, 4, 0,
    ]);
    expect(w.nudges).toEqual([60_000, 60_000]);
    expect(w.service.read().status.notCountedAgain).toBe(0);
  });

  it('an archived ferret behind the cap of a pass still waits: it is not said to keep its count, and the next pass reads it', async () => {
    const database = await seeded();
    const w = world(database, { listed: [], archived: ['old-1', 'old-2'], readsPerPass: 1, spend: () => RIGHT });
    await w.service.ingest();
    const old = (): readonly { readonly keepsOldPrice?: boolean | undefined }[] =>
      w.service.read().rows.filter(row => row.countedOldWay === true);
    expect(old()).toHaveLength(1);
    expect(old()[0]?.keepsOldPrice).toBeUndefined();
    await w.service.ingest();
    expect(old()).toHaveLength(0);
  });
});

describe('a recount that is stopped hard in the middle', () => {
  it('loses no row: what was written is new, the rest is still the old one, and the next daemon goes on to the end', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ferretry-recount-cut-'));
    directories.add(directory);
    const file = join(directory, 'analytics.sqlite');
    const open = (): Database => {
      const database = new Database(file, { create: true, strict: true });
      databases.add(database);
      return database;
    };
    const listed = [1, 2, 3, 4, 5].map(n => candidate(`f-${String(n)}`, `2026-12-20T0${String(n)}:00:00.000Z`));
    const first = open();
    await world(first, {
      listed,
      spend: () => ({ ...RIGHT, spend: { ...RIGHT.spend, outputTokens: 1 } as WholeSpend['spend'] }),
    }).service.ingest();
    asOldBuildWrote(first);

    // Two a pass. The first pass is written; the second hangs in its last read, and the process is gone.
    let reads = 0;
    const cut = world(first, {
      listed,
      readsPerPass: 2,
      spend: () => {
        reads += 1;
        return reads < 4 ? RIGHT : new Promise<never>(() => undefined);
      },
    });
    await cut.service.ingest();
    void cut.service.ingest();
    while (reads < 4) await new Promise(resolve => setImmediate(resolve));
    first.close();
    databases.delete(first);

    const next = world(open(), { listed, readsPerPass: 2, spend: () => RIGHT });
    expect(next.rebuildRequired).toBe(false);
    const outputs = (): (number | null)[] =>
      next.store
        .rows()
        .toSorted((a, b) => a.raw.id.localeCompare(b.raw.id))
        .map(row => row.raw.outputTokens);
    // The newest ended were counted again first; nobody is missing, nobody is half written.
    expect(outputs()).toEqual([1, 1, 1, 500, 500]);
    expect(next.service.read().status.notCountedAgain).toBe(3);
    await next.service.ingest();
    expect(next.service.read().status.notCountedAgain).toBe(1);
    await next.service.ingest();
    expect(outputs()).toEqual([500, 500, 500, 500, 500]);
    expect(next.service.read().status.notCountedAgain).toBe(0);
  });
});

describe('an answer over rows counted the old way', () => {
  it('says how many of the asked period’s sessions are in it, not how many the whole index holds', async () => {
    const database = await seeded();
    // A third session, counted by this build, in an earlier period.
    const early = { ...candidate('new-1', '2026-12-10T01:00:00.000Z'), createdAt: '2026-12-10T00:00:00.000Z' };
    // Only the early session is counted by this build here: the old two wait (their archived ferrets cannot be read back).
    const mixed = world(database, {
      listed: [early],
      archived: ['old-1', 'old-2'],
      archiveUnread: true,
      spend: () => RIGHT,
    });
    await mixed.service.ingest();
    expect(mixed.service.read().status.notCountedAgain).toBe(2);
    const { rows, now } = mixed.service.read();
    expect(
      rows
        .filter(row => row.countedOldWay === true)
        .map(row => row.id)
        .toSorted(),
    ).toEqual(['old-1', 'old-2']);
    const index = mixed.service.read().status;
    const period = queryAnalyticsRecords(rows, '{} [2026-12-20..2026-12-20]', { index, now, timeZone: 'UTC' });
    const earlier = queryAnalyticsRecords(rows, '{} [2026-12-10..2026-12-10]', { index, now, timeZone: 'UTC' });
    expect(period.scope).toMatchObject({ matched: 2, countedOldWay: 2 });
    expect(earlier.scope).toMatchObject({ matched: 1, countedOldWay: 0 });
  });
});

describe('the real index file written by ba34ccabd5 (the build before)', () => {
  // Written by that build's own code: old-a and old-b proven (no price: the old reader gave the cache writes no split), old-c a
  // refusal. Opened by this build, every row is still there and the two proven ones are counted again, never dropped or zeroed.
  const FIXTURE = join(import.meta.dir, '../../fixtures/analytics/index-ba34ccabd5.sqlite');
  const openCopy = async (): Promise<Database> => {
    const directory = await mkdtemp(join(tmpdir(), 'ferretry-index-before-'));
    directories.add(directory);
    const file = join(directory, 'analytics.sqlite');
    await copyFile(FIXTURE, file);
    const database = new Database(file, { create: true, strict: true });
    databases.add(database);
    return database;
  };
  const all = [
    candidate('old-a', '2026-12-20T01:00:00.000Z'),
    candidate('old-b', '2026-12-20T02:00:00.000Z'),
    candidate('old-c', '2026-12-20T03:00:00.000Z'),
  ];

  it('is kept with every row, and the two proven rows are marked as not counted again', async () => {
    const reopened = world(await openCopy(), {
      listed: [],
      archived: ['old-a', 'old-b', 'old-c'],
      spend: () => undefined,
    });
    expect(reopened.rebuildRequired).toBe(false);
    const rows = reopened.store.rows();
    expect(rows.map(row => [row.raw.id, row.raw.tokens, row.usageRefusal]).toSorted()).toEqual([
      ['old-a', 3_600, null],
      ['old-b', 7_200, null],
      ['old-c', null, 'transcript_unresolved'],
    ]);
    expect(rows.every(row => !row.signature.startsWith('r2:'))).toBe(true);
    const read = reopened.service.read();
    expect(read.status.notCountedAgain).toBe(2);
    expect(
      read.rows
        .filter(row => row.countedOldWay === true)
        .map(row => row.id)
        .toSorted(),
    ).toEqual(['old-a', 'old-b']);
  });

  it('keeps the old figures of a ferret whose transcript is gone, and counts the others again with a price', async () => {
    const database = await openCopy();
    const before = world(database, {
      listed: [],
      archived: ['old-a', 'old-b', 'old-c'],
      spend: () => undefined,
    }).store.rows();
    const gone = world(database, {
      listed: all,
      spend: () => ({ spend: { status: 'unreadable', note: 'the transcript is gone' }, model: undefined }),
    });
    await gone.service.ingest();
    // The two proven rows stay exactly as they were; the refusal row (nothing was ever counted) is refused again, still no figure, never 0.
    const proven = (rows: typeof before) =>
      rows.filter(row => row.usageRefusal === null).map(row => [row.raw, row.signature]);
    expect(proven(gone.store.rows())).toEqual(proven(before));
    expect(gone.store.rows().find(row => row.raw.id === 'old-c')?.raw.tokens).toBeNull();
    expect(gone.service.read().status.notCountedAgain).toBe(2);

    const again = world(database, { listed: all, spend: () => RIGHT });
    await again.service.ingest();
    for (const row of again.store.rows()) {
      expect(row.signature.startsWith('r2:')).toBe(true);
      expect(row.raw).toMatchObject({ tokens: 4_800, outputTokens: 500, equivalentApiCostUsdMicros: 41_250 });
    }
    expect(again.service.read().status.notCountedAgain).toBe(0);
  });
});

describe('an archived ferret counted while a model of it had no price', () => {
  const QUARTER = 15 * 60_000;
  const other = ANOTHER_LIST[0] as AnalyticsPricingRate;
  /** A list with a price for the model, in force from `validFrom`. */
  const priced = (validFrom: string): readonly AnalyticsPricingRate[] => [
    ...ANOTHER_LIST,
    { ...other, pricingKey: `invented:opus@${validFrom}`, modelId: 'claude-opus-5', validFrom },
  ];
  /** Two ferrets counted by the rules of today, then archived; `pass` answers how many of them a pass looked at and how many it read. */
  const archivedAfter = async (first: WholeSpend) => {
    const database = new Database(':memory:', { create: true, strict: true });
    databases.add(database);
    await world(database, { listed: BOTH, spend: () => first }).service.ingest();
    const state = { atMs: Date.parse('2026-12-23T00:00:00.000Z'), answer: first, prices: RATES };
    const start = () => {
      const w = world(database, {
        listed: [],
        archived: ['old-1', 'old-2'],
        now: () => new Date(state.atMs).toISOString(),
        prices: () => state.prices,
        spend: () => state.answer,
      });
      const pass = async (laterMs: number): Promise<readonly [number, number]> => {
        state.atMs += laterMs;
        const before = [w.read.length, w.folded.length] as const;
        await w.service.ingest();
        return [w.read.length - before[0], w.folded.length - before[1]];
      };
      return { ...w, pass };
    };
    return { state, start, ...start() };
  };

  for (const [name, first, dollars] of [
    ['no request of it', without(0, 2), null],
    ['only a part of it', without(1_000, 1), 1_000],
  ] as const)
    it(`is counted again once, at the first pass after the price is there (priced before: ${name})`, async () => {
      const w = await archivedAfter(first);
      const costs = () => w.service.read().rows.map(row => row.equivalentApiCostUsdMicros);
      expect(costs()).toEqual([dollars, dollars]);
      expect([await w.pass(0), await w.pass(QUARTER)]).toEqual([
        [0, 0],
        [0, 0],
      ]);
      // Another model gets a price, then this one from a day after both had ended: neither is a reason to read.
      w.state.prices = ANOTHER_LIST;
      expect(await w.pass(60_000)).toEqual([0, 0]);
      w.state.prices = priced('2026-12-21T00:00:00.000Z');
      expect(await w.pass(60_000)).toEqual([0, 0]);

      w.state.prices = priced('2026-01-01T00:00:00.000Z');
      w.state.answer = RIGHT;
      expect(await w.pass(60_000)).toEqual([2, 2]);
      expect(costs()).toEqual([41_250, 41_250]);
      for (const row of w.service.read().rows) {
        expect(row.tokens).toBe(4_800);
        expect([row.costGap, row.unpricedModel, row.atLeast, row.keepsOldPrice]).toEqual([
          null,
          undefined,
          undefined,
          undefined,
        ]);
      }
      // Counted: no list reads it again.
      w.state.prices = priced('2026-01-02T00:00:00.000Z');
      expect([await w.pass(QUARTER), await w.pass(QUARTER)]).toEqual([
        [0, 0],
        [0, 0],
      ]);
      expect(w.store.rows()).toHaveLength(2);
    });

  it('is read once for a list that does not price it after all, also when the daemon starts again', async () => {
    const w = await archivedAfter(without(0, 2));
    w.state.prices = priced('2026-01-01T00:00:00.000Z');
    expect([await w.pass(60_000), await w.pass(QUARTER), await w.pass(QUARTER)]).toEqual([
      [2, 2],
      [0, 0],
      [0, 0],
    ]);
    // A new start knows nothing of it: the small record is looked at once, the conversation not at all.
    const again = w.start();
    expect([await again.pass(QUARTER), await again.pass(QUARTER)]).toEqual([
      [2, 0],
      [0, 0],
    ]);
  });

  it('keeps its tokens when its conversation is gone by then, and is tried again only after a while', async () => {
    const w = await archivedAfter(without(0, 2));
    w.state.prices = priced('2026-01-01T00:00:00.000Z');
    w.state.answer = { spend: { status: 'unreadable', note: 'the transcript is gone' }, model: undefined };
    expect([await w.pass(60_000), await w.pass(60_000), await w.pass(QUARTER)]).toEqual([
      [2, 2],
      [0, 0],
      [2, 2],
    ]);
    expect(w.store.rows().map(row => row.raw.tokens)).toEqual([4_800, 4_800]);
  });

  it('reads two thousand of them only when the list has their price, and looks through them fast', async () => {
    const database = new Database(':memory:', { create: true, strict: true });
    databases.add(database);
    const ids = Array.from({ length: 2_000 }, (_, index) => `many-${String(index)}`);
    await world(database, {
      listed: ids.map(id => candidate(id, '2026-12-20T01:00:00.000Z')),
      spend: () => without(0, 2),
    }).service.ingest();
    const list = Array.from({ length: 3_000 }, (_, index) => ({
      ...other,
      pricingKey: `invented:${String(index)}`,
      modelId: `invented-${String(index)}`,
    }));
    const w = world(database, { listed: [], archived: ids, prices: () => list, spend: () => RIGHT });
    const began = performance.now();
    await w.service.ingest();
    const tookMs = performance.now() - began;
    console.log(`LOOK 2000 rows, 3000 prices: ${tookMs.toFixed(0)} ms`);
    expect(w.read).toHaveLength(0);
    expect(tookMs).toBeLessThan(2_000);
  });
});
