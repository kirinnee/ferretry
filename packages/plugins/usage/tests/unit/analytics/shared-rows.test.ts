import { describe, expect, it } from 'bun:test';
import type { ApiRequest } from '@ferretry/kernel/contract';
import type { AnalyticsRawSession } from '../../../contract/index.ts';
import {
  type AnalyticsIngestCandidate,
  AnalyticsIngestionService,
  SHARED_ROWS_MS,
} from '../../../daemon/lib/analytics/ingestion.ts';
import { type AnalyticsPricingRate, catalogIdentityOf, catalogRatesOf } from '../../../daemon/lib/analytics/pricing.ts';
import { foldFromSpend, type WholeSpend } from '../../../daemon/lib/analytics/spend-fold.ts';
import type {
  AnalyticsIndexStore,
  AnalyticsIngestedMarker,
  AnalyticsStoredSession,
  AnalyticsStoreStatus,
} from '../../../daemon/lib/analytics/store.ts';
import { insightsAnswer } from '../../../daemon/routes/insights.ts';

/**
 * ONE READ FOR THE QUESTIONS THAT COME TOGETHER. An Insights page over a full month asks once per day, all at once, and each question
 * used to read and price every row anew. The finished rows are shared for a few seconds, and thrown away the moment anything they are
 * made of moves: every way they could show something old has a case here.
 */
const rate = (input: number, modelId = 'invented-1'): AnalyticsPricingRate => ({
  pricingKey: `${modelId}@${String(input)}`,
  modelId,
  aliases: [`${modelId}-preview`],
  provider: 'openai',
  currency: 'USD',
  rates: {
    input,
    output: 0,
    cachedInput: 0,
    cacheWrite: 0,
    cacheWrite5m: null,
    cacheWrite1h: null,
    reasoning: null,
    image: null,
    tool: null,
  },
  source: { kind: 'manual' },
  verifiedAt: '2026-01-01T00:00:00.000Z',
  validFrom: '2026-01-01T00:00:00.000Z',
  validThrough: null,
  lastSyncedAt: null,
});

const candidate = (id: string, finishedAt = '2026-12-20T01:00:00.000Z'): AnalyticsIngestCandidate => ({
  id,
  agent: 'work',
  selectedModel: 'invented-1',
  contextWindow: null,
  harness: 'codex',
  mode: 'auto',
  label: null,
  cwd: '/work',
  parent: null,
  createdAt: '2026-12-20T00:00:00.000Z',
  startedAt: '2026-12-20T00:00:00.000Z',
  finishedAt,
  status: 'completed',
  firstOutputAt: null,
  turns: 1,
  contextEndPercent: 40,
});

const spent = (tokens: number, model = 'invented-1'): WholeSpend => ({
  model,
  spend: {
    status: 'read',
    turns: 1,
    calls: 1,
    inputTokens: tokens,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    outputTokens: 0,
    cost: { usdMicros: tokens, unpricedCalls: 0 },
  },
});

/** Freezes a row through and through: whoever changes a shared one fails here. */
const frozen = <T>(value: T): T => {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const part of Object.values(value)) frozen(part);
  }
  return value;
};

const world = () => {
  const saved = new Map<string, AnalyticsStoredSession>();
  const count = { reads: 0 };
  const store: AnalyticsIndexStore = {
    ingested: () =>
      new Map(
        [...saved.values()].map((row): [string, AnalyticsIngestedMarker] => [
          row.raw.id,
          {
            signature: row.signature,
            hasUsage: row.usageRefusal === null,
            tokens: row.raw.tokens,
            finishedAt: row.finishedAt,
            dollars: row.raw.equivalentApiCostUsdMicros,
          },
        ]),
      ),
    upsert: rows => {
      for (const row of rows) saved.set(row.raw.id, frozen(row));
    },
    forget: ids => {
      for (const id of ids) saved.delete(id);
    },
    rows: () => {
      count.reads += 1;
      return [...saved.values()];
    },
    row: id => saved.get(id),
    status: (): AnalyticsStoreStatus => ({
      schemaVersion: 5,
      sessions: saved.size,
      tokenSessions: saved.size,
      refusedUsageSessions: 0,
      // The same all along: a write in the same instant must not be missed.
      lastIngestedAt: null,
    }),
    drop: () => saved.clear(),
  };
  const state = {
    now: Date.parse('2026-12-23T00:00:00.000Z'),
    listed: [candidate('a'), candidate('b')] as readonly AnalyticsIngestCandidate[],
    prices: [rate(1_000_000)] as readonly AnalyticsPricingRate[],
    reasons: new Map<string, string>(),
    spend: (_id: string): WholeSpend | undefined => spent(1_000),
    /** A page that asks all the while: also in the middle of a pass, at every step that waits for something. */
    asking: false,
  };
  const seen: { readonly step: string; readonly rows: readonly AnalyticsRawSession[] }[] = [];
  const look = (step: string): void => {
    if (state.asking) seen.push({ step, rows: service.read().rows });
  };
  const later: { readonly delayMs: number; readonly fire: () => void }[] = [];
  const service = new AnalyticsIngestionService({
    candidates: {
      listCandidates: async () => {
        look('list');
        return state.listed;
      },
    },
    folds: {
      foldFor: async (id, aliasGroups) => {
        look('fold');
        return foldFromSpend(state.spend(id), aliasGroups);
      },
    },
    store,
    pricing: async () => {
      look('prices');
      return state.prices;
    },
    noPriceReasons: async () => {
      look('reasons');
      return state.reasons;
    },
    clock: { now: () => new Date(state.now).toISOString() },
    concurrency: 1,
    rebuildRequired: false,
    trigger: { nudge: () => undefined, after: (delayMs, fire) => later.push({ delayMs, fire }) },
  });
  const rowOf = (id: string): AnalyticsRawSession | undefined => service.read().rows.find(row => row.id === id);
  return { service, state, saved, count, later, seen, rowOf };
};

const ask = (q: string, extra: Record<string, string> = {}): ApiRequest =>
  ({
    method: 'GET',
    path: '/v1/usage/insights',
    query: new Map(Object.entries({ q, ...extra }).map(([name, value]) => [name, [value]])),
    headers: new Map(),
  }) as unknown as ApiRequest;

describe('the finished rows of the index', () => {
  it('are made once for the 62 questions of an open page', async () => {
    const w = world();
    await w.service.ingest();
    const before = w.count.reads;
    const reads = Array.from({ length: 62 }, () => w.service.read());
    expect(w.count.reads - before).toBe(1);
    expect(reads.every(read => read.rows === reads[0]?.rows && read.rows.length === 2)).toBe(true);
  });

  it('are made anew once their few seconds are over, and when the clock went back', async () => {
    const w = world();
    await w.service.ingest();
    const first = w.service.read().rows;
    w.state.now += SHARED_ROWS_MS - 1;
    expect(w.service.read().rows).toBe(first);
    w.state.now += 1;
    const second = w.service.read().rows;
    expect(second).not.toBe(first);
    w.state.now -= 1;
    expect(w.service.read().rows).not.toBe(second);
  });

  it('are let go by themselves, and an older wait never drops newer rows', async () => {
    const w = world();
    await w.service.ingest();
    const first = w.service.read().rows;
    expect(w.later.map(wait => wait.delayMs)).toEqual([SHARED_ROWS_MS]);
    w.state.now += SHARED_ROWS_MS;
    const second = w.service.read().rows;
    w.later[0]?.fire();
    expect(w.service.read().rows).toBe(second);
    w.later[1]?.fire();
    expect(w.service.read().rows).not.toBe(second);
    expect(second).toEqual(first);
  });

  it('are free as soon as they are thrown away: the wait that would let them go does not hold them', async () => {
    const w = world();
    await w.service.ingest();
    const held: WeakRef<readonly AnalyticsRawSession[]>[] = [];
    // Twenty times a page asks and a mark moves: each time new rows, the ones before are thrown away.
    for (let n = 0; n < 20; n += 1) {
      held.push(new WeakRef(w.service.read().rows));
      w.state.now += SHARED_ROWS_MS;
    }
    await new Promise(resolve => setTimeout(resolve, 0));
    Bun.gc(true);
    // No wait has ended. The newest rows are held, and the engine may still see one or two on its stack: never all twenty.
    expect(w.later).toHaveLength(20);
    expect(held.filter(each => each.deref() !== undefined).length).toBeLessThan(5);
  });

  it('show a write of the index at once', async () => {
    const w = world();
    w.state.asking = true;
    await w.service.ingest();
    expect(w.rowOf('a')?.tokens).toBe(1_000);
    // The same number of rows and the same moment: only the figures of one moved (it was resumed and ended again).
    w.state.listed = [candidate('a', '2026-12-20T02:00:00.000Z'), candidate('b')];
    w.state.spend = () => spent(5_000);
    await w.service.ingest();
    expect(w.rowOf('a')).toMatchObject({ tokens: 5_000, equivalentApiCostUsdMicros: 5_000 });
    expect(w.rowOf('b')?.tokens).toBe(1_000);
  });

  it('show a ferret that came, one that is gone, and an index made anew', async () => {
    const w = world();
    w.state.asking = true;
    await w.service.ingest();
    const ids = () => w.service.read().rows.map(row => row.id);
    expect(ids()).toEqual(['a', 'b']);
    w.state.listed = [candidate('a'), candidate('b'), candidate('c')];
    await w.service.ingest();
    expect(ids()).toEqual(['a', 'b', 'c']);
    // One goes and one comes: the count stays.
    w.state.listed = [candidate('a'), candidate('b'), candidate('d')];
    await w.service.ingest();
    expect(ids()).toEqual(['a', 'b', 'd']);
    // Only gone, nothing written.
    w.state.listed = [candidate('a'), candidate('b')];
    expect((await w.service.ingest()).ingested).toBe(0);
    expect(ids()).toEqual(['a', 'b']);
    w.state.listed = [candidate('a'), candidate('b'), candidate('d')];
    w.state.spend = () => spent(7_000);
    w.seen.length = 0;
    await w.service.rebuild();
    // Asked right after the index was emptied: nothing, never the rows from before.
    expect(w.seen.find(each => each.step === 'prices')?.rows).toEqual([]);
    expect(w.service.read().rows.map(row => row.tokens)).toEqual([7_000, 7_000, 7_000]);
  });

  it('show a price edit after the pass that took it in', async () => {
    const w = world();
    w.state.asking = true;
    await w.service.ingest();
    expect(w.rowOf('a')?.equivalentApiCostCurrentUsdMicros).toBe(1_000);
    w.state.prices = [rate(3_000_000)];
    w.state.spend = () => ({
      ...spent(1_000),
      spend: { ...spent(1_000).spend, cost: { usdMicros: 3_000, unpricedCalls: 0 } } as never,
    });
    w.seen.length = 0;
    await w.service.ingest();
    // From the moment the pass has the new list, every answer is made with it.
    const during = (step: string) =>
      w.seen.find(each => each.step === step)?.rows[0]?.equivalentApiCostCurrentUsdMicros;
    expect([during('prices'), during('reasons'), during('list')]).toEqual([1_000, 3_000, 3_000]);
    expect(w.rowOf('a')).toMatchObject({
      equivalentApiCostCurrentUsdMicros: 3_000,
      equivalentApiCostUsdMicros: 3_000,
    });
  });

  it('show the new prices and the new reasons also while the pass that brought them still runs, and when it wrote nothing', async () => {
    const w = world();
    w.state.asking = true;
    w.state.prices = [];
    w.state.spend = () => ({
      model: 'invented-1',
      spend: {
        ...spent(1_000).spend,
        cost: { usdMicros: 0, unpricedCalls: 1, why: 'no price for invented-1 in the rate catalog at that time' },
      } as never,
    });
    await w.service.ingest();
    expect(w.rowOf('a')?.costGap).toBe('unknown_pricing_model');
    w.state.reasons = new Map([['invented-1', 'Runs on your own computer']]);
    const summary = await w.service.ingest();
    expect(summary.ingested).toBe(0);
    expect(w.rowOf('a')?.costGap).toContain('Runs on your own computer');
  });

  it('show the mark of a kept row at once, though nothing was written, and take it off again', async () => {
    const w = world();
    w.state.asking = true;
    await w.service.ingest();
    expect(w.rowOf('a')?.keepsOldPrice).toBeUndefined();
    const whole = w.state.spend;
    // Read again for a new price list, and the read finds less: the row is kept, and it ended later than the row says.
    w.state.prices = [rate(2_000_000)];
    w.state.listed = [candidate('a', '2026-12-20T03:00:00.000Z'), candidate('b')];
    w.state.spend = () => spent(10);
    expect((await w.service.ingest()).ingested).toBe(0);
    expect(w.rowOf('a')).toMatchObject({ tokens: 1_000, keepsOldPrice: true, atLeast: true, lacksTokens: true });
    expect(w.rowOf('b')).toMatchObject({ tokens: 1_000, keepsOldPrice: true });
    w.state.spend = whole;
    w.state.prices = [rate(1_000_000)];
    w.state.listed = [candidate('a'), candidate('b')];
    expect((await w.service.ingest()).ingested).toBe(0);
    expect(w.rowOf('a')?.keepsOldPrice).toBeUndefined();
    expect(w.rowOf('a')?.atLeast).toBeUndefined();
  });

  it('are changed by no question, and a caller with a narrowed view gets its own rows only', async () => {
    const w = world();
    await w.service.ingest();
    const rows = frozen(w.service.read().rows);
    const subsystem = { index: () => w.service.read() };
    const members = [{ id: 'a', parent: null }];
    const registry = { members, canSee: () => true, touches: () => true } as never;
    const answer = (request: ApiRequest, mine = false) =>
      insightsAnswer(subsystem, request, 'box', mine ? { mayRead: id => id === 'a' } : undefined, undefined, registry);
    const seen = (response: ReturnType<typeof answer>): readonly { readonly id?: string }[] =>
      (JSON.parse(response.body) as { results: { id?: string }[] }).results;
    const all = answer(ask('{}'));
    for (const q of ['{}', '{day="2026-12-20"}', 'sum by (day) {}', 'sum(cost_usd) by (model)', '{tree="a"}'])
      expect(answer(ask(q)).status).toBe(200);
    expect(seen(answer(ask('{}'), true)).map(row => row.id)).toEqual(['a']);
    // After the narrowed question the next one still sees everything, from the same shared rows.
    expect(answer(ask('{}')).body).toEqual(all.body);
    expect(
      seen(all)
        .map(row => row.id)
        .toSorted(),
    ).toEqual(['a', 'b']);
    expect(w.service.read().rows).toBe(rows);
  });
});

describe('the names of a price list', () => {
  it('are found by every spelling, and each list answers for itself', () => {
    const cheap = [rate(1), rate(2, 'invented-2'), rate(9, ' ')];
    const other = [rate(5, 'invented-2')];
    expect(catalogIdentityOf(cheap, 'Invented-1-preview')).toMatchObject({
      raw: 'Invented-1-preview',
      modelId: 'invented-1',
    });
    expect(catalogIdentityOf(other, 'Invented-1-preview')?.modelId).toBe('invented-1-preview');
    expect(catalogRatesOf(cheap, 'invented-2').map(each => each.rates.input)).toEqual([2]);
    expect(catalogRatesOf(other, 'invented-2').map(each => each.rates.input)).toEqual([5]);
    expect(catalogRatesOf(other, 'invented-1')).toEqual([]);
    for (const none of [null, undefined, '', '  ']) expect(catalogIdentityOf(cheap, none)).toBeNull();
  });

  it('remember a spelling, and an endless row of odd names neither fills the memory nor gives a wrong one', () => {
    const list = [rate(1)];
    const first = catalogIdentityOf(list, 'invented-1');
    expect(catalogIdentityOf(list, 'invented-1')).toBe(first);
    for (let n = 0; n < 1_200; n += 1)
      expect(catalogIdentityOf(list, `odd-${String(n)}`)?.modelId).toBe(`odd-${String(n)}`);
    const again = catalogIdentityOf(list, 'invented-1');
    expect(again).toEqual(first);
    // It was forgotten on the way: the map has an end.
    expect(again).not.toBe(first);
  });

  it('keep the order of the list when a model has several prices', () => {
    const list = [rate(1), { ...rate(2), validFrom: '2026-06-01T00:00:00.000Z' }];
    expect(catalogRatesOf(list, 'invented-1')).toEqual(list);
  });
});
