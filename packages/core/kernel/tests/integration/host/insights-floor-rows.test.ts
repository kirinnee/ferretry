/**
 * What the Insights index does with a finished ferret whose figures are not whole, over the daemon AS WIRED (real Usage plugin, real
 * Conversation reader, the real index and its store, the real background reader of the folds) and the shapes the harnesses really
 * write (invented words and numbers): a proven row is never replaced by a smaller read (a cut or replaced transcript, then a price edit);
 * a last line that is not whole gives a floor that is stored and read again; a tool that reports 3 turns is not stored as 1.
 * Unit tests alone missed exactly these.
 */
import { expect, test } from 'bun:test';
import { StubAsksV2 } from '../../../../asks/contract/testing/v2.ts';
import type { FerretId } from '../../../../ferrets/contract/index.ts';
import { FakeFerrets, ferretId } from '../../../../ferrets/contract/testing/index.ts';
import { FakeVault } from '../../../../vault/contract/testing/index.ts';
import { fixedClock, testHost } from '../../../testing/index.ts';
import type { ModelPriceCatalog } from '../../../../../plugins/logins/contract/index.ts';
import { fakeLogins, sampleLogin } from '../../../../../plugins/logins/contract/testing/index.ts';
import { instantFromEpochMs } from '@ferretry/std';
import { daemonImplementations } from '../../../src/generated/plugins.ts';

const real = (id: string) => {
  const found = daemonImplementations.find(implementation => implementation.manifest.id === id);
  if (found === undefined) throw new Error(`the generated registry has no ${id} half`);
  return found;
};

const stamp = (n: number) => instantFromEpochMs(Date.UTC(2026, 11, 20, 9) + n * 1_000);

const CATALOGS: readonly ModelPriceCatalog[] = [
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
  {
    id: 'openai',
    codex: {
      models: [
        {
          id: 'gpt-6.2-sol',
          price: {
            provider: 'openai',
            input: 1,
            output: 8,
            cacheRead: 0.1,
            reasoning: 8,
            source: 'https://prices.example.test/catalog',
            verified: '2026-01-01',
          },
        },
      ],
    },
  },
];

const human = (n: number) => ({
  type: 'user',
  uuid: `user-${n}`,
  sessionId: 'invented-claude',
  timestamp: stamp(n),
  message: { role: 'user', content: 'Invented prompt.' },
});

const enc = (records: readonly object[]) =>
  new TextEncoder().encode(`${records.map(r => JSON.stringify(r)).join('\n')}\n`);
const small = (n: number, atMs: number, model = 'claude-sonnet-5-5') =>
  [0, 1].map(line => ({
    type: 'assistant',
    uuid: `b-${n}-${line}`,
    sessionId: 's',
    timestamp: instantFromEpochMs(atMs + line),
    message: {
      id: `msg_01${String(n).padStart(22, 'A')}`,
      model,
      role: 'assistant',
      type: 'message',
      content: [{ type: 'text', text: 'x' }],
      usage: {
        input_tokens: 3,
        output_tokens: 1000,
        cache_read_input_tokens: 100_000,
        cache_creation_input_tokens: 2_000,
        cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 2_000 },
      },
    },
  })); // $0.057009 each
async function world(
  budgets: object,
  nowMs = Date.UTC(2026, 11, 20, 23, 0),
  count = 1,
  prices: readonly ModelPriceCatalog[] = CATALOGS,
) {
  const fake = new FakeFerrets();
  const files = new Map<string, { token: string; bytes: Uint8Array; m: number }>();
  for (let i = 0; i < count; i++) {
    const id = ferretId('f' + i);
    files.set(id, { token: 't0' + i, bytes: enc([human(0)]), m: 1 });
    fake.add({
      id,
      name: 'f' + i,
      harness: 'claude-code',
      state: 'working',
      login: 'work',
      createdAt: instantFromEpochMs(nowMs - 6.9 * 86400000),
      stateAt: instantFromEpochMs(nowMs - 1000),
    });
  }
  let bytesRead = 0;
  const ferrets = Object.assign(fake, {
    reading: async (id: FerretId) =>
      ({
        transcriptBytes: async () => {
          const f = files.get(id)!;
          return {
            format: 'claude',
            file: f.token,
            size: f.bytes.length,
            mtimeMs: f.m,
            ownerCreatedAt: instantFromEpochMs(nowMs - 6.9 * 86400000),
            read: async (o: number, l: number) => {
              bytesRead += Math.min(l, f.bytes.length - o);
              return f.bytes.slice(o, o + l);
            },
            stat: async () => ({ size: f.bytes.length, mtimeMs: f.m }),
            close: async () => undefined,
          };
        },
      }) as never,
  });
  const logins = fakeLogins([sampleLogin('work'), sampleLogin('home')]);
  logins.setModelPrices(prices);
  const clock = fixedClock(instantFromEpochMs(nowMs));
  const h = await testHost({
    plugins: [real('mailbox'), real('conversation'), real('usage')],
    clock,
    fakes: { ferrets, logins, vault: new FakeVault(), asks: new StubAsksV2() },
    config: { 'usage.yaml': { budgets: { work: budgets }, timeZone: 'UTC' } },
  });
  const view = async () => (await h.request('GET', '/v1/usage/budgets')).json<{ budgets: unknown[] }>().budgets[0];
  const ticks = async (n = 60) => {
    for (let i = 0; i < n; i++) {
      await h.runJob('usage-budget');
      await new Promise(r => setTimeout(r, 10));
    }
    return await view();
  };
  return { h, fake, files, view, ticks, logins, clock, read: () => bytesRead };
}
const T0 = Date.UTC(2026, 11, 20, 23, 0);
type World = Awaited<ReturnType<typeof world>>;
const put = (w: World, id: string, bytes: Uint8Array) => {
  const f = w.files.get(id);
  if (f === undefined) return;
  f.bytes = bytes;
  f.m += 1;
};
const setF = async (w: World, id: string, over: object) => {
  const existing = (await w.fake.list()).find(each => each.id === id);
  if (existing !== undefined) w.fake.add({ ...existing, ...over } as never);
};
const batch = (from: number, n: number, at: number, model?: string) =>
  Array.from({ length: n }, (_, k) => small(from + k, at + k * 100, model)).flat();
interface InsightsAnswer {
  readonly results?: readonly Record<string, number | string | boolean | null | undefined>[];
  readonly running?: unknown;
  readonly scope?: Record<string, number | undefined>;
}
const row = async (w: World, id: string, running = false) => {
  const a = (
    await w.h.request('GET', '/v1/usage/insights', {
      query: { q: '{}', session: id, ...(running ? { running: 'true' } : {}) },
    })
  ).json<InsightsAnswer>();
  const r = (a.results ?? []).find(x => x.id === id) ?? a.results?.[0];
  return r === undefined
    ? { none: true, running: a.running }
    : {
        tok: r.tokens,
        in: r.inputTokens,
        cr: r.cachedInputTokens,
        cw: r.cacheWriteInputTokens,
        out: r.outputTokens,
        usd: r.equivalentApiCostUsdMicros,
        turns: r.turns,
        pm: r.pricingModel,
        gap: r.costGap,
        old: r.countedOldWay,
        atLeast: r.atLeast,
        scope: [a.scope?.matched, a.scope?.atLeast, a.scope?.countedOldWay],
      };
};
const stop = async (w: World, id: string) => {
  await setF(w, id, { state: 'stopped', stateAt: instantFromEpochMs(w.clock.nowMs()) });
};
const ingest = async (w: World) => {
  await w.h.runJob('usage-ingest');
};
const price = (mul: number, id = 'claude-sonnet-5-5') =>
  [
    {
      id: 'anthropic',
      claude: {
        models: [
          {
            id,
            price: {
              provider: 'anthropic',
              input: 3 * mul,
              output: 15 * mul,
              cacheRead: 0.3 * mul,
              cacheWrite5m: 3.75 * mul,
              cacheWrite1h: 6 * mul,
              source: 'https://prices.example.test/catalog',
              verified: '2026-01-01',
            },
          },
        ],
      },
    },
  ] as ModelPriceCatalog[];
const B = { daily: { trigger: 5000, hard: 10000 } };

const rowOf = async (w: Awaited<ReturnType<typeof world>>, id: string) =>
  (await row(w, id)) as {
    readonly none?: true;
    readonly tok: number | null;
    readonly usd: number | null;
    readonly turns: number | null;
    readonly atLeast?: boolean;
  };

test('a proven row is not shrunk by a read of fewer requests: a cut transcript, then a price edit, leaves the row whole', async () => {
  const w = await world(B);
  try {
    put(w, 'f0', enc([human(0), ...batch(0, 20, T0 - 3_600_000)]));
    await w.ticks(5);
    await stop(w, 'f0');
    await ingest(w);
    const exact = await rowOf(w, 'f0');
    expect(exact.tok).toBeGreaterThan(0);
    expect(exact.atLeast).not.toBe(true);
    // The transcript was cut to 5 requests; a price edit sends the row to be read again.
    put(w, 'f0', enc([human(0), ...batch(0, 5, T0 - 3_600_000)]));
    await w.clock.advance(3_600_000);
    w.logins.setModelPrices(price(2));
    await ingest(w);
    const after = await rowOf(w, 'f0');
    expect(after.tok).toBe(exact.tok);
    expect(after.usd).toBe(exact.usd);
    // And it is not read again on the next pass (the wait of a kept row).
    await ingest(w);
    expect((await rowOf(w, 'f0')).tok).toBe(exact.tok);
  } finally {
    await w.h.stop();
  }
}, 120_000);

test('a last line that is not whole gives a floor, stored; the line arrives, and the row is made exact when it is read again', async () => {
  const w = await world(B);
  try {
    const whole = enc([human(0), ...batch(0, 20, T0 - 3_600_000)]);
    const half = new TextEncoder().encode(JSON.stringify(small(99, T0)[0]).slice(0, 120));
    const bytes = new Uint8Array(whole.length + half.length);
    bytes.set(whole);
    bytes.set(half, whole.length);
    put(w, 'f0', bytes);
    await w.ticks(5);
    await stop(w, 'f0');
    await ingest(w);
    const floor = await rowOf(w, 'f0');
    // Figures, not nothing: what came before the half line is counted, and the row says "at least".
    expect(floor.none).not.toBe(true);
    expect(floor.tok).toBeGreaterThan(0);
    expect(floor.atLeast).toBe(true);
    // The line arrives (and a request with it); a quarter hour later the row is read again and is exact.
    put(w, 'f0', enc([human(0), ...batch(0, 21, T0 - 3_600_000)]));
    await w.clock.advance(16 * 60_000);
    await ingest(w);
    const exact = await rowOf(w, 'f0');
    expect(exact.atLeast).not.toBe(true);
    expect(exact.tok ?? 0).toBeGreaterThan(floor.tok ?? 0);
  } finally {
    await w.h.stop();
  }
}, 120_000);

test('a tool that reports 3 turns is not stored as one turn: the ferret’s own counter is used', async () => {
  const w = await world(B);
  try {
    Object.assign(w.fake, { reading: async () => ({}) });
    w.fake.setTurnUsage(
      ferretId('f0'),
      [1, 2, 3].map(k => ({
        turn: k,
        at: instantFromEpochMs(T0 - 60_000 * (5 - k)),
        model: 'anthropic/claude-sonnet-5-5',
        inputTokens: 1_000,
        outputTokens: 100,
      })),
    );
    w.fake.setIngestEvidence(ferretId('f0'), { turns: 3 });
    await stop(w, 'f0');
    await ingest(w);
    const stored = await rowOf(w, 'f0');
    expect(stored.none).not.toBe(true);
    expect(stored.turns).toBe(3);
  } finally {
    await w.h.stop();
  }
}, 120_000);

test('fewer tokens never win, whatever the end time: a cut transcript with the end time moved keeps the larger row and says at least', async () => {
  const w = await world(B);
  try {
    put(w, 'f0', enc([human(0), ...batch(0, 20, T0 - 3_600_000)]));
    await w.ticks(5);
    await stop(w, 'f0');
    await ingest(w);
    const exact = await rowOf(w, 'f0');
    expect(exact.atLeast).not.toBe(true);
    // Cut to 5 requests, the session ended later (its end time moved), and a price edit sends the row to be read again.
    put(w, 'f0', enc([human(0), ...batch(0, 5, T0 - 3_600_000)]));
    await w.clock.advance(7_200_000);
    await setF(w, 'f0', { state: 'stopped', stateAt: instantFromEpochMs(w.clock.nowMs()) });
    w.logins.setModelPrices(price(2));
    await ingest(w);
    const after = await rowOf(w, 'f0');
    expect(after.tok).toBe(exact.tok);
    expect(after.atLeast).toBe(true);
  } finally {
    await w.h.stop();
  }
}, 120_000);

/**
 * COSTS WORKED OUT BY HAND: uncached input, output, cache read, 5-minute write, 1-hour write, at $3, $15, $0.30, $3.75 and $6 a
 * million tokens. Through the real reader, fold and index, for the shapes a Claude transcript really has.
 */
type Used = readonly [number, number, number, number, number];
const PRICED = 'claude-sonnet-5-5';
const NO_PRICE = 'claude-nobody-9';
const START = T0 - 3_600_000;
const ONCE: Used = [111, 222, 333, 444, 555];
const byHand = (u: Used): number => Math.round(u[0] * 3 + u[1] * 15 + u[2] * 0.3 + u[3] * 3.75 + u[4] * 6);
const added = (u: Used): number => u.reduce((sum, each) => sum + each, 0);
const said = (key: string, at: number, model: string, u: Used, part = 0, extra: object = {}) => ({
  type: 'assistant',
  uuid: `h-${key}-${String(part)}`,
  sessionId: 's',
  timestamp: instantFromEpochMs(at + part),
  message: {
    id: `msg_01${key.padStart(22, 'Z')}`,
    model,
    role: 'assistant',
    type: 'message',
    content: [{ type: 'text', text: 'x' }],
    usage: {
      input_tokens: u[0],
      output_tokens: u[1],
      cache_read_input_tokens: u[2],
      cache_creation_input_tokens: u[3] + u[4],
      cache_creation: { ephemeral_5m_input_tokens: u[3], ephemeral_1h_input_tokens: u[4] },
    },
  },
  ...extra,
});
const failed = (n: number, error: string) => ({
  ...said(`limit${String(n)}`, START + 900_000 + n, '<synthetic>', [0, 0, 0, 0, 0]),
  isApiErrorMessage: true,
  error,
});
const limitNotice = (n: number) => failed(n, 'rate_limit');
const unsplit = (key: string, at: number) => {
  const line = said(key, at, PRICED, ONCE);
  const { cache_creation: _split, ...usage } = line.message.usage;
  return { ...line, message: { ...line.message, usage } };
};
const HAND: readonly (readonly [string, readonly object[], object])[] = [
  ['both cache lifetimes in one request', [said('a', START, PRICED, ONCE)], { usd: byHand(ONCE), tok: added(ONCE) }],
  [
    'one request in three lines whose output grows',
    [
      said('b', START, PRICED, [111, 1, 333, 444, 555], 0),
      said('b', START, PRICED, [111, 50, 333, 444, 555], 1),
      said('b', START, PRICED, ONCE, 2),
    ],
    { usd: byHand(ONCE), tok: added(ONCE) },
  ],
  [
    'a model with no price, and a limit notice',
    [said('c', START, NO_PRICE, ONCE), limitNotice(1), limitNotice(2)],
    { usd: null },
  ],
  [
    'a model with no price, and an empty request of a priced one (never "at least $0")',
    [said('c', START, NO_PRICE, ONCE), said('d', START + 500, PRICED, [0, 0, 0, 0, 0])],
    { usd: null },
  ],
  [
    'one model priced, one not',
    [said('d', START, PRICED, ONCE), said('e', START + 500, NO_PRICE, ONCE)],
    { usd: byHand(ONCE), atLeast: true, tok: 2 * added(ONCE) },
  ],
  [
    'only answers of a login that failed: 0 dollars, and known',
    [failed(1, 'authentication_failed')],
    { usd: 0, tok: 0 },
  ],
  [
    'a login that failed, and then it went on',
    [failed(1, 'authentication_failed'), human(7), said('d', START, PRICED, ONCE)],
    { usd: byHand(ONCE), tok: added(ONCE) },
  ],
  ['an answer that failed at the server, perhaps in its middle: unknown', [failed(1, 'server_error')], { usd: null }],
  ['a question nobody answered: unknown', [], { usd: null }],
  [
    'a priced model and a limit notice',
    [said('d', START, PRICED, ONCE), limitNotice(1)],
    { usd: byHand(ONCE), tok: added(ONCE), pm: PRICED },
  ],
  [
    '200 requests over 12 MB',
    Array.from({ length: 200 }, (_, n) =>
      said(`big${String(n)}`, START + n * 100, PRICED, ONCE, 0, { toolUseResult: 'y'.repeat(60_000) }),
    ),
    { usd: 200 * byHand(ONCE), tok: 200 * added(ONCE) },
  ],
  [
    'requests copied again by a resumed conversation',
    [
      said('g', START, PRICED, ONCE),
      said('h', START + 500, PRICED, ONCE),
      human(5),
      said('g', START, PRICED, ONCE),
      said('h', START + 500, PRICED, ONCE),
      said('i', START + 900, PRICED, ONCE),
    ],
    { usd: 3 * byHand(ONCE), tok: 3 * added(ONCE) },
  ],
  [
    'a cache write with no split by lifetime',
    [said('g', START, PRICED, ONCE), unsplit('h', START + 500)],
    { usd: byHand(ONCE), atLeast: true, tok: 2 * added(ONCE) },
  ],
];
for (const [name, lines, want] of HAND)
  test(`an ended Claude ferret costs what a person works out by hand: ${name}`, async () => {
    const w = await world(B);
    try {
      put(w, 'f0', enc([human(0), ...lines]));
      await stop(w, 'f0');
      await ingest(w);
      expect(await row(w, 'f0')).toMatchObject(want);
    } finally {
      await w.h.stop();
    }
  });
