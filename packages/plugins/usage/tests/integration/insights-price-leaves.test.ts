/**
 * WHAT AN ENDED FERRET COST STANDS when the price list changes, over the real Usage and Conversation halves. A model that leaves the
 * list ("no price now") takes no dollars from a row that was counted: the row keeps them and says so. A price that is corrected
 * reaches every row. A row that is kept is not read again while nothing moved. A running ferret beside it says it has no price, never
 * 0, and nobody is counted twice. Made-up ferrets and prices only.
 */
import { describe, expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import type { FerretId, AccountingTranscriptBytes as HarnessTranscriptBytes } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { FakeMailbox } from '@ferretry/core-mailbox/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import type { ModelPriceCatalog } from '@ferretry/plugin-logins/contract';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { realDaemonRegistry } from '../../../../../scripts/test/two-release/real-release.ts';
import { type AnalyticsResponse, InsightsChanged, LiveCostSchema, UsagePort } from '../../contract/index.ts';
import { INSIGHTS_STATE } from '../../contract/state.ts';

const { daemonImplementations } = await realDaemonRegistry();
const real = (id: string) => {
  const found = daemonImplementations.find(implementation => implementation.manifest.id === id);
  if (found === undefined) throw new Error(`the generated registry has no ${id} half`);
  return found;
};

const stamp = (n: number) => instantFromEpochMs(Date.UTC(2026, 11, 20, 9) + n * 1_000);
const USAGE = (write: number, read: number) => ({
  input_tokens: 10,
  output_tokens: 20,
  cache_read_input_tokens: read,
  cache_creation_input_tokens: write,
  cache_creation: { ephemeral_5m_input_tokens: write, ephemeral_1h_input_tokens: 0 },
});
/** A cache write with NO split by lifetime: the reading is a floor ("at least") for a reason that has nothing to do with a price. */
const USAGE_NO_SPLIT = (write: number) => ({
  input_tokens: 10,
  output_tokens: 20,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: write,
});
const line = (n: number, type: string, message: object) => ({
  type,
  uuid: `${type}-${String(n)}`,
  sessionId: 'invented-claude',
  timestamp: stamp(n),
  message,
});
const asked = (n: number) => line(n, 'user', { role: 'user', content: 'Invented brief.' });
const answered = (n: number, id: string, write: number, read: number, model = 'claude-sonnet-5-5') =>
  line(n, 'assistant', {
    id,
    model,
    role: 'assistant',
    type: 'message',
    content: [{ type: 'text', text: 'Invented reply.' }],
    usage: USAGE(write, read),
  });

const priceOf = (input: number, output: number) => ({
  provider: 'anthropic' as const,
  input,
  output,
  cacheRead: input / 10,
  cacheWrite5m: input * 1.25,
  cacheWrite1h: input * 2,
  source: 'https://prices.example.test/catalog',
  verified: '2026-01-01',
});
/** Two models priced; the lead of the two-model case used both. */
const TWO_PRICED = (sonnet: number): readonly ModelPriceCatalog[] => [
  {
    id: 'anthropic',
    claude: {
      models: [
        { id: 'claude-sonnet-5-5', price: priceOf(sonnet, sonnet * 5) },
        { id: 'claude-haiku-5-5', price: priceOf(1, 5) },
      ],
    },
  },
];
const ONE_PRICED = (sonnet: number): readonly ModelPriceCatalog[] => [
  { id: 'anthropic', claude: { models: [{ id: 'claude-sonnet-5-5', price: priceOf(sonnet, sonnet * 5) }] } },
];

const PRICED: readonly ModelPriceCatalog[] = [
  {
    id: 'anthropic',
    claude: {
      models: [
        {
          id: 'claude-sonnet-5-5',
          price: {
            provider: 'anthropic',
            input: 3,
            output: 15,
            cacheRead: 0.3,
            cacheWrite5m: 3.75,
            cacheWrite1h: 6,
            source: 'https://prices.example.test/catalog',
            verified: '2026-01-01',
          },
        },
      ],
    },
  },
];

async function boot(twoModels = false, withFloor = false, prices?: readonly ModelPriceCatalog[], lead?: object[]) {
  const fake = new FakeFerrets();
  const counters = { reads: 0, bytes: 0 };
  const transcripts = new Map<string, object[]>([
    ['lead', [asked(0), answered(2, 'req-1', 4_000, 0), asked(10), answered(12, 'req-2', 0, 4_000)]],
    ['runner', [asked(0), answered(2, 'run-1', 4_000, 0)]],
  ]);
  fake.add({ id: ferretId('lead'), harness: 'claude-code', state: 'stopped', login: 'work', createdAt: stamp(0) });
  fake.add({ id: ferretId('runner'), harness: 'claude-code', state: 'working', login: 'work', createdAt: stamp(0) });
  const ferrets = Object.assign(fake, {
    reading: async (id: FerretId) =>
      ({
        transcriptBytes: async (): Promise<HarnessTranscriptBytes | undefined> => {
          const encode = () =>
            new TextEncoder().encode(`${(transcripts.get(String(id)) ?? []).map(r => JSON.stringify(r)).join('\n')}\n`);
          return {
            format: 'claude',
            file: `invented-file-${String(id)}`,
            size: encode().length,
            mtimeMs: 1,
            ownerCreatedAt: stamp(0),
            spendFromOffset: 0,
            read: async (offset: number, length: number) => {
              const bytes = encode().slice(offset, offset + length);
              counters.reads += 1;
              counters.bytes += bytes.length;
              return bytes;
            },
            stat: async () => ({ size: encode().length, mtimeMs: encode().length }),
            close: async () => undefined,
          };
        },
      }) as never,
  });
  if (twoModels)
    transcripts.set('lead', [
      asked(0),
      answered(2, 'req-1', 4_000, 0),
      asked(10),
      answered(12, 'req-2', 0, 4_000),
      asked(20),
      answered(22, 'req-3', 3_000, 0, 'claude-haiku-5-5'),
    ]);
  if (lead !== undefined) transcripts.set('lead', lead);
  if (withFloor) {
    transcripts.set('floor', [
      asked(0),
      line(2, 'assistant', {
        id: 'floor-1',
        model: 'claude-sonnet-5-5',
        role: 'assistant',
        type: 'message',
        content: [{ type: 'text', text: 'Invented reply.' }],
        usage: USAGE_NO_SPLIT(4_000),
      }),
      asked(10),
      answered(12, 'floor-2', 0, 4_000),
    ]);
    fake.add({ id: ferretId('floor'), harness: 'claude-code', state: 'stopped', login: 'work', createdAt: stamp(0) });
  }
  // An archived ferret leaves the live list; its record and its conversation are still read by its id.
  const archived: FerretId[] = [];
  const listed = ferrets.list.bind(ferrets);
  Object.assign(ferrets, {
    archivedFerrets: () => archived,
    list: async (...filter: Parameters<typeof listed>) =>
      (await listed(...filter)).filter(ferret => !archived.includes(ferret.id)),
  });
  const logins = fakeLogins([sampleLogin('work')]);
  logins.setModelPrices(prices ?? (twoModels ? TWO_PRICED(3) : PRICED));
  const clock = fixedClock(stamp(1_000));
  const h = await testHost({
    plugins: [real('conversation'), real('usage')],
    clock,
    fakes: { ferrets, logins, vault: new FakeVault(), asks: new StubAsksV2(), mailbox: new FakeMailbox() },
  });
  return {
    h,
    clock,
    ferrets,
    logins,
    counters,
    archive: (id: string) => void archived.push(ferretId(id)),
    grow: (id: string, ...more: object[]) => void transcripts.get(id)?.push(...more),
    /** The conversation file is gone (cleaned up): the ferret reads as an empty file from now on. */
    lose: (id: string) => void transcripts.set(id, []),
  };
}
type World = Awaited<ReturnType<typeof boot>>;

interface Row {
  readonly id: string;
  readonly state?: string;
  readonly tokens: number | null;
  readonly equivalentApiCostUsdMicros: number | null;
  readonly costGap?: string | null;
  readonly keepsOldPrice?: true;
}
const insights = async (w: World, q = 'tokens'): Promise<{ results: Row[] } & AnalyticsResponse> =>
  (await w.h.request('GET', '/v1/usage/insights', { query: { q, running: 'true' } })).json() as never;
const rowsOf = async (w: World): Promise<readonly Row[]> => (await insights(w)).results;
const settleCost = async (w: World, under?: string) => {
  let cost = LiveCostSchema.parse(
    (await w.h.request('GET', '/v1/usage/cost', { query: under === undefined ? {} : { under } })).json(),
  );
  for (let tries = 0; tries < 400 && cost.coverage.pending > 0; tries += 1) {
    await new Promise(resolve => setTimeout(resolve, 10));
    cost = LiveCostSchema.parse(
      (await w.h.request('GET', '/v1/usage/cost', { query: under === undefined ? {} : { under } })).json(),
    );
  }
  return cost;
};
describe('what an ended ferret cost, on its own page', () => {
  // The page takes the stored row first and the cost route while there is none, so both must say one number.
  for (const [name, lead, micros] of [
    ['one request written as two lines', [asked(0), answered(2, 'one', 0, 4_000), answered(3, 'one', 0, 4_000)], 1_530],
    ['a cache write with its lifetime', [asked(0), answered(2, 'one', 4_000, 0)], 15_330],
  ] as const)
    test(`the stored row and the cost route state one number: ${name}`, async () => {
      const w = await boot(false, false, undefined, [...lead]);
      const route = (await settleCost(w, 'lead')).sessions.find(session => String(session.id) === 'lead');
      await w.h.runJob('usage-ingest');
      const row = (await rowsOf(w)).find(each => each.id === 'lead');
      expect([row?.equivalentApiCostUsdMicros, route?.total?.usdMicros]).toEqual([micros, micros]);
      await w.h.stop();
    });
});

describe('a price the owner writes', () => {
  /** The real route: the owner's own price for the only model, as the app sends it. */
  const write = async (w: World, input: number, expected?: string) => {
    const seen = (await w.h.request('GET', '/v1/usage/pricing')).json<{ catalogFingerprint: string }>();
    return await w.h.request('PATCH', '/v1/usage/pricing', {
      body: {
        expectedCatalogFingerprint: expected ?? seen.catalogFingerprint,
        operations: [
          {
            op: 'upsert',
            rate: {
              pricingKey: 'invented:own',
              modelId: 'claude-sonnet-5-5',
              aliases: [],
              provider: 'anthropic',
              currency: 'USD',
              rates: {
                input,
                output: input * 5,
                cachedInput: input / 10,
                cacheWrite: null,
                cacheWrite5m: (input * 5) / 4,
                cacheWrite1h: input * 2,
                reasoning: null,
                image: null,
                tool: null,
              },
              source: { kind: 'manual' },
              validFrom: '2026-01-01T00:00:00.000Z',
              validThrough: null,
              verifiedAt: '2026-01-01T00:00:00.000Z',
              lastSyncedAt: null,
            },
          },
        ],
      },
    });
  };
  const leadOf = async (w: World) => (await rowsOf(w)).find(row => row.id === 'lead');
  /** Seconds go by, and what they started ends. No ferret ends, no turn ends, no quarter hour. */
  const seconds = async (w: World, count: number): Promise<void> => {
    for (let turn = 0; turn < 20; turn += 1) await Bun.sleep(1);
    await w.clock.advance(count * 1_000);
    for (let turn = 0; turn < 20; turn += 1) await Bun.sleep(1);
    await w.h.settle();
  };

  test('is in the index within seconds while no ferret ends, and the limit of today counts it', async () => {
    const w = await boot();
    w.logins.setModelPrices([]);
    await w.h.runJob('usage-ingest');
    expect((await leadOf(w))?.equivalentApiCostUsdMicros).toBeNull();
    const today = async () => await w.h.provided(UsagePort).spentToday({ tz: 'UTC' });
    expect(await today()).toMatchObject({ micros: 0, unpriced: 1 });

    expect((await write(w, 3_000_000)).status).toBe(200);
    await seconds(w, 5);

    // 20 input, 40 output, 4,000 read, 4,000 written for five minutes, at $3, $15, $0.30 and $3.75 a million.
    expect((await leadOf(w))?.equivalentApiCostUsdMicros).toBe(60 + 600 + 1_200 + 15_000);
    expect(await today()).toEqual({ micros: 16_860, unpriced: 0 });
    await w.h.stop();
  });

  test('reaches an archived ferret that had none, once and for good, and brings it back to no list', async () => {
    const w = await boot();
    w.logins.setModelPrices([]);
    await w.h.runJob('usage-ingest');
    w.archive('lead');
    await w.h.runJob('usage-ingest');
    expect((await leadOf(w))?.equivalentApiCostUsdMicros).toBeNull();

    expect((await write(w, 3_000_000)).status).toBe(200);
    await seconds(w, 5);
    expect((await leadOf(w))?.equivalentApiCostUsdMicros).toBe(16_860);
    const reads = w.counters.reads;
    await seconds(w, 16 * 60);
    await w.h.runJob('usage-ingest');
    expect(w.counters.reads).toBe(reads);
    expect((await rowsOf(w)).filter(row => row.id === 'lead')).toHaveLength(1);
    await w.h.stop();
  });

  for (const place of ['listed', 'archived'] as const)
    test(`ends the question about an older count that lost its price, and the count is made anew (${place})`, async () => {
      const w = await boot();
      await w.h.runJob('usage-ingest');
      // As a build before the new rules left it: the same row with the bare signature.
      w.h
        .state('usage')
        .databases.get(INSIGHTS_STATE.path)
        ?.exec("UPDATE analytics_sessions SET signature = substr(signature, 4) WHERE signature LIKE 'r2:%'");
      if (place === 'archived') w.archive('lead');
      w.logins.setModelPrices([]);
      await w.h.runJob('usage-ingest');
      const today = async () => await w.h.provided(UsagePort).spentToday({ tz: 'UTC' });
      expect(await leadOf(w)).toMatchObject({
        countedOldWay: true,
        keepsOldPrice: true,
        keptForPrice: 'claude-sonnet-5-5',
      });
      expect(await today()).toEqual({
        micros: 16_860,
        unpriced: 1,
        noPrice: [{ session: 'lead', model: 'claude-sonnet-5-5' }],
        onlyPricesMissing: true,
      });

      // Half the price: the new amount stands, not the kept one.
      expect((await write(w, 1_500_000)).status).toBe(200);
      await seconds(w, 5);
      const after = await leadOf(w);
      expect(after?.equivalentApiCostUsdMicros).toBe(8_430);
      for (const mark of ['countedOldWay', 'keepsOldPrice', 'keptForPrice']) expect(after).not.toHaveProperty(mark);
      expect(await today()).toEqual({ micros: 8_430, unpriced: 0 });
      await w.h.stop();
    });

  test('a refused edit, and one that says what the list says, start no pass', async () => {
    const w = await boot();
    expect((await write(w, 3_000_000)).status).toBe(200);
    await w.h.runJob('usage-ingest');
    await seconds(w, 5);
    // Every pass says so when it ends.
    const passes = (): number => w.h.published.filter(each => each.event === InsightsChanged.name).length;
    const before = passes();
    expect((await write(w, 9_000_000, 'a'.repeat(64))).status).toBe(409);
    expect((await write(w, 3_000_000)).status).toBe(200);
    await seconds(w, 60);
    expect(passes() - before).toBe(0);
    // And one that says something else starts one.
    expect((await write(w, 6_000_000)).status).toBe(200);
    await seconds(w, 5);
    expect(passes() - before).toBe(1);
    expect((await leadOf(w))?.equivalentApiCostUsdMicros).toBe(2 * 16_860);
    await w.h.stop();
  });
});

describe('the dollars of an ended ferret when the price list changes', () => {
  test('a price list that loses a model: the ended row keeps its old dollars and says so, the running row has no price (never 0), nobody counted twice', async () => {
    const w = await boot();
    await settleCost(w);
    await w.h.runJob('usage-ingest');
    const before = await rowsOf(w);
    const lead = before.find(row => row.id === 'lead');
    expect(lead?.equivalentApiCostUsdMicros ?? 0).toBeGreaterThan(0);
    // The price of the only model goes away ("no price now"); the index and the running ferrets read again.
    w.logins.setModelPrices([]);
    await w.clock.advance(60_000);
    await w.h.runJob('usage-ingest');
    await settleCost(w);
    const after = await rowsOf(w);
    for (const id of ['lead', 'runner']) expect(after.filter(row => row.id === id)).toHaveLength(1);
    const leadAfter = after.find(row => row.id === 'lead');
    // The ended row keeps what it was priced at, with its tokens, and says the price is the old one.
    expect(leadAfter?.equivalentApiCostUsdMicros).toBe(lead?.equivalentApiCostUsdMicros ?? null);
    expect(leadAfter?.tokens).toBe(lead?.tokens ?? null);
    expect(leadAfter?.keepsOldPrice).toBe(true);
    // The running row has no price now: tokens counted, dollars a gap that says why, never 0.
    const runner = after.find(row => row.id === 'runner');
    expect(runner?.tokens ?? 0).toBeGreaterThan(0);
    if (runner?.equivalentApiCostUsdMicros === null) expect(runner.costGap ?? null).not.toBeNull();
    else expect(runner?.equivalentApiCostUsdMicros ?? 0).toBeGreaterThan(0);
    // And the price comes back: the row is read again at the new list and says nothing about an old price.
    w.logins.setModelPrices(PRICED);
    await w.clock.advance(20 * 60_000);
    await w.h.runJob('usage-ingest');
    const back = (await rowsOf(w)).find(row => row.id === 'lead');
    expect(back?.equivalentApiCostUsdMicros).toBe(lead?.equivalentApiCostUsdMicros ?? null);
    await w.h.stop();
  });

  test('the price is gone AND the conversation is gone: the old dollars and tokens stand, and the cost figure of the ended ferret does not fall', async () => {
    const w = await boot();
    const costBefore = await settleCost(w, 'lead');
    await w.h.runJob('usage-ingest');
    const lead = (await rowsOf(w)).find(row => row.id === 'lead');
    expect(lead?.equivalentApiCostUsdMicros ?? 0).toBeGreaterThan(0);
    w.logins.setModelPrices([]);
    w.lose('lead');
    await w.clock.advance(60_000);
    await w.h.runJob('usage-ingest');
    const rows = await rowsOf(w);
    expect(rows.filter(row => row.id === 'lead')).toHaveLength(1);
    const after = rows.find(row => row.id === 'lead');
    expect(after?.equivalentApiCostUsdMicros).toBe(lead?.equivalentApiCostUsdMicros ?? null);
    expect(after?.tokens).toBe(lead?.tokens ?? null);
    expect(after?.keepsOldPrice).toBe(true);
    // What a budget reads for this ferret does not fall by itself: the figure is the same or says it is partial, never a smaller exact one.
    const costAfter = await settleCost(w, 'lead');
    const ownTotal = (cost: typeof costAfter) => cost.sessions.find(each => each.id === 'lead')?.total ?? null;
    const was = ownTotal(costBefore)?.usdMicros ?? 0;
    const now = ownTotal(costAfter)?.usdMicros ?? 0;
    if (now < was) expect(costAfter.coverage.pending + (ownTotal(costAfter)?.unpricedCalls ?? 0)).toBeGreaterThan(0);
    await w.h.stop();
  });

  test('two models, one leaves the price list: the stored dollars stand, and a plain price CUT still replaces the row', async () => {
    const w = await boot(true);
    await settleCost(w);
    await w.h.runJob('usage-ingest');
    const lead = (await rowsOf(w)).find(row => row.id === 'lead');
    expect(lead?.equivalentApiCostUsdMicros ?? 0).toBeGreaterThan(0);
    expect(lead?.keepsOldPrice).toBeUndefined();
    // Haiku leaves the list; sonnet stays. The new reading prices only part of the calls, so it is a smaller number: it must not win.
    w.logins.setModelPrices(ONE_PRICED(3));
    await w.clock.advance(60_000);
    await w.h.runJob('usage-ingest');
    const kept = (await rowsOf(w)).find(row => row.id === 'lead');
    expect(kept?.equivalentApiCostUsdMicros).toBe(lead?.equivalentApiCostUsdMicros ?? null);
    expect(kept?.keepsOldPrice).toBe(true);
    expect(kept?.tokens).toBe(lead?.tokens ?? null);
    // Both models come back at a CHEAPER sonnet price: every call is priced, so the row is read again and takes the new, lower figure.
    w.logins.setModelPrices(TWO_PRICED(2));
    await w.clock.advance(20 * 60_000);
    await w.h.runJob('usage-ingest');
    const cut = (await rowsOf(w)).find(row => row.id === 'lead');
    expect(cut?.keepsOldPrice).toBeUndefined();
    expect(cut?.equivalentApiCostUsdMicros ?? 0).toBeGreaterThan(0);
    expect(cut?.equivalentApiCostUsdMicros ?? 0).toBeLessThan(lead?.equivalentApiCostUsdMicros ?? 0);
    await w.h.stop();
  });

  test('a row kept for its price is not read in full again while nothing moved (reads over four passes, 16 minutes apart)', async () => {
    const w = await boot(true);
    await settleCost(w);
    await w.h.runJob('usage-ingest');
    w.logins.setModelPrices(ONE_PRICED(3));
    await w.clock.advance(60_000);
    await w.h.runJob('usage-ingest');
    const afterKeep = w.counters.reads;
    for (let pass = 0; pass < 3; pass += 1) {
      await w.clock.advance(16 * 60_000);
      await w.h.runJob('usage-ingest');
    }
    // The three later passes read nothing of the kept ferret: the price list and its end time are what they were.
    expect(w.counters.reads - afterKeep).toBeLessThanOrEqual(0);
    expect((await rowsOf(w)).find(row => row.id === 'lead')?.keepsOldPrice).toBe(true);
    await w.h.stop();
  });

  test('a price that is CORRECTED reaches an "at least" row too (a floor made for a reason that is not a missing price)', async () => {
    // The list says 10 times too much; two ended ferrets, one exact and one "at least" (a cache write with no split by lifetime).
    const w = await boot(false, true, ONE_PRICED(30));
    await settleCost(w);
    await w.h.runJob('usage-ingest');
    const before = await rowsOf(w);
    const exactBefore = before.find(row => row.id === 'lead')?.equivalentApiCostUsdMicros ?? 0;
    const floorBefore = before.find(row => row.id === 'floor');
    expect(exactBefore).toBeGreaterThan(0);
    expect(floorBefore?.equivalentApiCostUsdMicros ?? 0).toBeGreaterThan(0);
    // The list is corrected: every call is still priced, only cheaper.
    w.logins.setModelPrices(ONE_PRICED(3));
    await w.clock.advance(60_000);
    await w.h.runJob('usage-ingest');
    const after = await rowsOf(w);
    const exactAfter = after.find(row => row.id === 'lead')?.equivalentApiCostUsdMicros ?? 0;
    const floorAfter = after.find(row => row.id === 'floor')?.equivalentApiCostUsdMicros ?? 0;
    expect(exactAfter).toBeLessThan(exactBefore / 5);
    expect(floorAfter).toBeLessThan((floorBefore?.equivalentApiCostUsdMicros ?? 0) / 5);
    expect(after.find(row => row.id === 'floor')?.keepsOldPrice).toBeUndefined();
    await w.h.stop();
  });

  for (const order of ['the write with no split FIRST', 'the write with no split LAST'] as const)
    test(`the ORDER of the calls does not decide whether a kept price is kept (${order}, then a model leaves the list)`, async () => {
      const noSplit = line(2, 'assistant', {
        id: 'ns-1',
        model: 'claude-sonnet-5-5',
        role: 'assistant',
        type: 'message',
        content: [{ type: 'text', text: 'Invented reply.' }],
        usage: USAGE_NO_SPLIT(4_000),
      });
      const sonnet = answered(12, 'req-2', 0, 4_000);
      const haiku = answered(22, 'req-3', 3_000, 0, 'claude-haiku-5-5');
      const calls = order === 'the write with no split FIRST' ? [noSplit, sonnet, haiku] : [sonnet, haiku, noSplit];
      const w = await boot(
        false,
        false,
        TWO_PRICED(3),
        [asked(0), ...calls.flatMap(call => [call, asked(call === noSplit ? 30 : 31)])].slice(0, -1),
      );
      await settleCost(w);
      await w.h.runJob('usage-ingest');
      const before = (await rowsOf(w)).find(row => row.id === 'lead');
      expect(before?.equivalentApiCostUsdMicros ?? 0).toBeGreaterThan(0);
      // Haiku leaves the list: the row keeps what it was counted at, whatever came first in the transcript.
      w.logins.setModelPrices(ONE_PRICED(3));
      await w.clock.advance(60_000);
      await w.h.runJob('usage-ingest');
      const after = (await rowsOf(w)).find(row => row.id === 'lead');
      expect(after?.equivalentApiCostUsdMicros).toBe(before?.equivalentApiCostUsdMicros ?? null);
      expect(after?.keepsOldPrice).toBe(true);
      await w.h.stop();
    });
});
