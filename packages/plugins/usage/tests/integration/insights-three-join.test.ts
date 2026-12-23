/**
 * THREE PIECES THAT MEET: the Insights index with its price rule (P9), the running ferrets in an Insights answer (rami) and the
 * daemon's "something moved" event (auto live, khalid). Git saw only text where they touch; these are the places where the RULES meet,
 * over the real Usage and Conversation halves:
 *
 *  1. A running ferret's row moves by an event: still ONE row for it, and its number is the cost route's number.
 *  2. A ferret ends while the page is being looked at: one row all the way (running, ended, indexed), the event said once per 2.5 s.
 *  3. A price list that loses a model ("no price now"): the ended row keeps its old dollars and says so, the running row says it has
 *     no price (never 0), and neither is counted twice; with the conversation gone too the old dollars still stand; and the figure of
 *     the cost route (what a budget reads) for the ended ferret does not move.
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
import { type AnalyticsResponse, LiveCostSchema } from '../../contract/index.ts';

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

async function boot(
  extraRunners = 0,
  twoModels = false,
  withFloor = false,
  prices?: readonly ModelPriceCatalog[],
  lead?: object[],
) {
  const fake = new FakeFerrets();
  const counters = { reads: 0, bytes: 0 };
  const transcripts = new Map<string, object[]>([
    ['lead', [asked(0), answered(2, 'req-1', 4_000, 0), asked(10), answered(12, 'req-2', 0, 4_000)]],
    ['runner', [asked(0), answered(2, 'run-1', 4_000, 0)]],
  ]);
  fake.add({ id: ferretId('lead'), harness: 'claude-code', state: 'stopped', login: 'work', createdAt: stamp(0) });
  fake.add({ id: ferretId('runner'), harness: 'claude-code', state: 'working', login: 'work', createdAt: stamp(0) });
  for (let n = 0; n < extraRunners; n += 1) {
    const id = `busy-${String(n)}`;
    transcripts.set(id, [asked(0), answered(2, `${id}-1`, 4_000, 0)]);
    fake.add({ id: ferretId(id), harness: 'claude-code', state: 'working', login: 'work', createdAt: stamp(0) });
  }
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
const said = (w: World) => w.h.published.filter(each => each.event === 'usage.figures-changed');

describe('the index, the running rows and the figures event, together', () => {
  test("a running ferret moves by an event: still one row for it, and its number is the cost route's number", async () => {
    const w = await boot();
    await settleCost(w);
    await w.h.runJob('usage-ingest');
    // A page reads Insights with its running ferrets: the daemon looks at them from now on (the first look is a move).
    const first = (await rowsOf(w)).filter(row => row.id === 'runner');
    expect(first).toHaveLength(1);
    await w.h.runJob('usage-live');
    expect(said(w)).toHaveLength(1);
    const leadBefore = (await rowsOf(w)).find(row => row.id === 'lead');
    // The runner makes one more request; after 2.5 s the daemon says so, ONCE, and the next read has the new number.
    w.grow('runner', asked(300), answered(302, 'run-2', 0, 8_000));
    await w.clock.advance(2_600);
    await w.h.runJob('usage-live');
    expect(said(w)).toHaveLength(2);
    // The read the event asked for runs in the background: wait for it a moment (the old rule waited up to 10 s for its own re-check).
    let rows = await rowsOf(w);
    for (
      let tries = 0;
      tries < 100 && (rows.find(row => row.id === 'runner')?.tokens ?? 0) <= (first[0]?.tokens ?? 0);
      tries += 1
    ) {
      await new Promise(resolve => setTimeout(resolve, 10));
      await settleCost(w, 'runner');
      rows = await rowsOf(w);
    }
    const runner = rows.filter(row => row.id === 'runner');
    expect(runner).toHaveLength(1);
    expect((runner[0]?.tokens ?? 0) > (first[0]?.tokens ?? 0)).toBe(true);
    // One number: the row's dollars are what the cost route says this ferret has spent so far.
    const cost = await settleCost(w, 'runner');
    const own = cost.sessions.find(session => String(session.id) === 'runner');
    expect(runner[0]?.equivalentApiCostUsdMicros).toBe(own?.total?.usdMicros ?? null);
    // The ended ferret's row did not move with the event.
    expect(rows.find(row => row.id === 'lead')).toEqual(leadBefore);
    await w.h.stop();
  });

  test('a ferret ends while a page looks: one row all the way, and the event is said at most once per 2.5 s', async () => {
    const w = await boot();
    await settleCost(w);
    await w.h.runJob('usage-ingest');
    await rowsOf(w);
    await w.h.runJob('usage-live');
    const eventsAt = (): number => said(w).length;
    const start = eventsAt();
    w.ferrets.setState(ferretId('runner'), 'stopped');
    w.grow('runner', asked(400), answered(402, 'run-3', 0, 6_000));
    for (let pass = 0; pass < 6; pass += 1) {
      await w.clock.advance(500);
      await w.h.runJob('usage-live');
      // At every moment of the ending, whichever of the registry and the index knows the ferret, it is in ONE row.
      expect((await rowsOf(w)).filter(row => row.id === 'runner')).toHaveLength(1);
      if (pass === 3) await w.h.runJob('usage-ingest');
    }
    // Six passes over 3 s: at most two events (one per 2.5 s), however many things moved.
    expect(eventsAt() - start).toBeLessThanOrEqual(2);
    const ended = (await rowsOf(w)).filter(row => row.id === 'runner');
    expect(ended).toHaveLength(1);
    expect(ended[0]?.state).toBe('ended');
    await w.h.stop();
  });

  test('a busy pack: an event makes a moved ferret read again at the next ask, and the minute stays inside a ceiling', async () => {
    const BUSY = 20;
    const w = await boot(BUSY);
    await settleCost(w);
    await w.h.runJob('usage-ingest');
    await rowsOf(w);
    await w.h.runJob('usage-live');
    const before = { ...w.counters };
    // One minute: every busy ferret writes a line each second, the daemon looks each second, the page asks every 2.5 s.
    let line = 100;
    for (let second = 1; second <= 60; second += 1) {
      for (let n = 0; n < BUSY; n += 1)
        w.grow(`busy-${String(n)}`, asked(line), answered(line + 2, `busy-${String(n)}-${String(line)}`, 0, 4_000));
      line += 10;
      await w.clock.advance(1_000);
      await w.h.runJob('usage-live');
      if (second % 3 === 0) {
        await rowsOf(w);
        await settleCost(w);
      }
    }
    const reads = w.counters.reads - before.reads;
    const bytes = w.counters.bytes - before.bytes;
    console.log(
      `PROBE busy pack, 1 min, ${String(BUSY)} ferrets writing each second: ${String(reads)} transcript reads, ${String(bytes)} bytes, events ${String(said(w).length)}`,
    );
    // MEASURED on a test server (Intel), same scene, one minute: the old rule (a running ferret is read again every 10 s): 1,021 transcript
    // reads and 13.2 MB; with the event marking the ferret stale: 2,526 reads and 14.9 MB (+13 % bytes; more reads, because a re-read is
    // several page reads). A ceiling a busy pack must never pass, not a promise about the machine it runs on.
    expect(reads).toBeLessThanOrEqual(5_000);
    expect(bytes).toBeLessThanOrEqual(20_000_000);
    // Events are one for the whole machine, at most one per 2.5 s.
    expect(said(w).length).toBeLessThanOrEqual(25);
    await w.h.stop();
  });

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

  test('MUST 1: two models, one leaves the price list: the stored dollars stand, and a plain price CUT still replaces the row', async () => {
    const w = await boot(0, true);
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

  test('MUST 2: a row kept for its price is not read in full again while nothing moved (reads over four passes, 16 minutes apart)', async () => {
    const w = await boot(0, true);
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

  test('A1: a price that is CORRECTED reaches an "at least" row too (a floor made for a reason that is not a missing price)', async () => {
    // The list says 10 times too much; two ended ferrets, one exact and one "at least" (a cache write with no split by lifetime).
    const w = await boot(0, false, true, ONE_PRICED(30));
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
        0,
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
