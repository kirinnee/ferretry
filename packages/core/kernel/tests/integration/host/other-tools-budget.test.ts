/**
 * A budget must count the tools that keep NO transcript bytes (OpenCode, Copilot, Kiro, dsh, the Ferretry harness): Conversation
 * answers `unsupported` for them, and they report what they spent only through their harness's `usage.turns` (Ferrets'
 * `turnUsage`). Each tool's report is shaped as its OWN reader writes it (see the fixtures named at `SHAPES`): OpenCode names the
 * model `provider/model`, the ACP tools (Kiro, dsh, the Ferretry harness) name no model at all, and a cache write comes with no
 * split by lifetime. The daemon as wired (real Usage plugin, real Conversation, the background reader of the folds, the budget and
 * its tick): a ferret of such a tool past the hard limit IS stopped, the login says 'at least' when a tool reports nothing at all
 * (never a clean 0), and a request on a model with no price is said, never counted as nothing.
 */
import { expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import type { ModelPriceCatalog } from '../../../../../plugins/logins/contract/index.ts';
import { fakeLogins, sampleLogin } from '../../../../../plugins/logins/contract/testing/index.ts';
import { StubAsksV2 } from '../../../../asks/contract/testing/v2.ts';
import type { FerretId, TurnUsage } from '../../../../ferrets/contract/index.ts';
import { FakeFerrets, ferretId } from '../../../../ferrets/contract/testing/index.ts';
import { FakeVault } from '../../../../vault/contract/testing/index.ts';
import { daemonImplementations } from '../../../src/generated/plugins.ts';
import { fixedClock, testHost } from '../../../testing/index.ts';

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
];

/** One request of 5M uncached input on a priced model: $15 apiece at $3 per million. */
const turn = (n: number, model: string | null = 'claude-sonnet-5-5'): TurnUsage => ({
  turn: n,
  at: stamp(10 + n),
  ...(model === null ? {} : { model }),
  inputTokens: 5_000_000,
  outputTokens: 0,
});

interface Spec {
  readonly id: string;
  /** The login it ran on (default `work`, the budgeted one). */
  readonly login?: string;
  readonly harness?: string;
  /** The model the ferret was selected with (its own document), which stands in where a tool names none. */
  readonly selected?: string;
  readonly state: 'working' | 'stopped';
  /** What the tool reports; `undefined` is a tool that reports nothing at all. */
  readonly turns: readonly TurnUsage[] | undefined;
}

/** The daemon as wired: every ferret on the login `work` ($10 soft, $20 hard a day), its harness giving NO transcript bytes. */
async function boot(specs: readonly Spec[]) {
  const fake = new FakeFerrets();
  for (const spec of specs) {
    const id = ferretId(spec.id);
    fake.add({
      id,
      name: spec.id,
      harness: spec.harness ?? 'opencode',
      state: spec.state,
      login: spec.login ?? 'work',
      createdAt: stamp(0),
      stateAt: stamp(50),
    });
    if (spec.selected !== undefined) fake.setIngestEvidence(id, { selectedModel: spec.selected });
    if (spec.turns !== undefined) fake.setTurnUsage(id, spec.turns);
    else fake.forgetTurnUsage(id);
  }
  // No `transcriptBytes` on the harness: Conversation answers 'unsupported'.
  const ferrets = Object.assign(fake, { reading: async (_id: FerretId) => ({}) as never });
  const logins = fakeLogins([sampleLogin('work')]);
  logins.setModelPrices(CATALOGS);
  const h = await testHost({
    // The REAL Mailbox, Conversation and Usage halves as the generated registry builds them (Usage needs Conversation, built before it).
    plugins: [real('mailbox'), real('conversation'), real('usage')],
    clock: fixedClock(stamp(100)),
    fakes: { ferrets, logins, vault: new FakeVault(), asks: new StubAsksV2() },
    config: { 'usage.yaml': { budgets: { work: { daily: { trigger: 10, hard: 20 } } }, timeZone: 'UTC' } },
  });
  type Standing = {
    budget: {
      level: string;
      measured: boolean;
      partial?: true;
      unpriced: number;
      requests?: number;
      daily?: { spentUsd: number };
    };
  };
  const standing = async (): Promise<Standing | undefined> =>
    (await h.request('GET', '/v1/usage/budgets')).json<{ budgets: Standing[] }>().budgets[0];
  /** Tick the budget until the background reader has read every ferret (the first ticks only ask for them). */
  const settle = async (wholeOnly = true, requests = 0, rounds = 400): Promise<Standing | undefined> => {
    let last: Standing | undefined;
    for (let round = 0; round < rounds; round += 1) {
      await h.runJob('usage-budget');
      last = await standing();
      if (
        last?.budget.measured === true &&
        (!wholeOnly || last.budget.partial !== true) &&
        (last.budget.requests ?? 0) >= requests
      )
        return last;
      await new Promise<void>(resolve => setTimeout(resolve, 5));
    }
    return last;
  };
  return { h, fake, settle, standing };
}

/**
 * The report each tool's own reader writes (the recorded shapes, with invented numbers: the models and counts are the shapes'
 * own, the figures are made up so that every request costs a round sum):
 * - OpenCode: `plugins/opencode/tests/fixtures/spike/export-deny.json` names the model by `providerID` + `id` and the reader
 *   (`exportUsage`) joins them as `provider/model`; its cache write comes with no split by lifetime.
 * - Copilot: `plugins/copilot/tests/fixtures/events-1.0.121-usage.jsonl`: a model name, input, output and the cache counts.
 * - Kiro, dsh, the Ferretry harness: the ACP `usage` record (`inputTokens`, `outputTokens`) and NOTHING else: no model, no cache.
 */
const SHAPES: readonly {
  readonly tool: string;
  readonly harness: string;
  readonly selected?: string;
  readonly request: (n: number) => TurnUsage;
  /** Dollars one request costs, and whether the amount is only a floor (a cache write with no split is priced as the cheaper). */
  readonly dollars: number;
  readonly floor: boolean;
}[] = [
  {
    tool: 'OpenCode',
    harness: 'opencode',
    request: n => ({ ...turn(n, 'anthropic/claude-sonnet-5-5'), cacheWriteTokens: 1_000_000 }),
    dollars: 18.75,
    floor: true,
  },
  { tool: 'Copilot', harness: 'copilot', request: n => turn(n, 'claude-sonnet-5-5'), dollars: 15, floor: false },
  {
    tool: 'Kiro',
    harness: 'kiro',
    selected: 'claude-sonnet-5-5',
    request: n => turn(n, null),
    dollars: 15,
    floor: false,
  },
  {
    tool: 'dsh',
    harness: 'dsh',
    selected: 'claude-sonnet-5-5',
    request: n => turn(n, null),
    dollars: 15,
    floor: false,
  },
  {
    tool: 'the Ferretry harness',
    harness: 'ferretry-harness',
    selected: 'claude-sonnet-5-5',
    request: n => turn(n, null),
    dollars: 15,
    floor: false,
  },
];

for (const shape of SHAPES) {
  test(`${shape.tool}: a ferret past the HARD limit IS stopped, and the amount is the report's`, async () => {
    // Arrange: the running ferret made two requests, the finished one made one: past the $20 hard limit.
    const spec = { harness: shape.harness, ...(shape.selected === undefined ? {} : { selected: shape.selected }) };
    const w = await boot([
      { id: 'running', state: 'working', turns: [shape.request(1), shape.request(2)], ...spec },
      { id: 'finished', state: 'stopped', turns: [shape.request(1)], ...spec },
    ]);
    try {
      // Act
      const standing = await w.settle(!shape.floor, 3);
      // Assert: priced (nothing unpriced), stopped, and a floor says so while it still stops.
      expect(standing?.budget.unpriced).toBe(0);
      expect(standing?.budget.level).toBe('over_hard');
      expect(standing?.budget.daily?.spentUsd).toBeCloseTo(3 * shape.dollars, 2);
      expect(standing?.budget.partial === true).toBe(shape.floor);
      expect(w.fake.stops.map(stop => stop.ferret)).toEqual([ferretId('running')]);
    } finally {
      await w.h.stop();
    }
  });
}

test('a tool that reports nothing at all stays "at least", never a clean 0', async () => {
  const w = await boot([
    { id: 'silent', state: 'stopped', turns: undefined },
    // A report with no turn in it (Kiro's pane reports none; a ferret before its first turn) is not proof of nothing spent.
    { id: 'empty', state: 'stopped', turns: [] },
  ]);
  try {
    let standing = await w.standing();
    for (let round = 0; round < 40; round += 1) {
      await w.h.runJob('usage-budget');
      standing = await w.standing();
      await new Promise<void>(resolve => setTimeout(resolve, 5));
    }
    expect(standing?.budget.partial).toBe(true);
    expect(standing?.budget.level).not.toBe('over_hard');
    expect(w.fake.stops).toEqual([]);
  } finally {
    await w.h.stop();
  }
});

test('a request on a model with no price is SAID, never counted as nothing; a near name is never guessed', async () => {
  // Arrange: two priced requests ($30, past the hard limit) and two that stay unpriced: another provider's model that the list
  // does not hold (OpenCode's recorded `deepseek/deepseek-flash`) and a near spelling of a priced one.
  const w = await boot([
    {
      id: 'running',
      state: 'working',
      turns: [turn(1), turn(2), turn(3, 'deepseek/deepseek-flash'), turn(4, 'anthropic/claude-sonnet-9')],
    },
  ]);
  try {
    const standing = await w.settle(false, 4);
    expect(standing?.budget.unpriced).toBe(2);
    expect(standing?.budget.level).toBe('over_hard');
    expect(w.fake.stops.map(stop => stop.ferret)).toEqual([ferretId('running')]);
  } finally {
    await w.h.stop();
  }
});

/** The clock moves `by` ms and the budget ticks, then the background reader gets a moment of real time. */
const tick = async (w: Awaited<ReturnType<typeof boot>>, rounds: number, by = 60_000) => {
  for (let round = 0; round < rounds; round += 1) {
    await w.h.clock.advance(by);
    await w.h.runJob('usage-budget');
    await new Promise<void>(resolve => setTimeout(resolve, 80));
  }
  const standing = await w.standing();
  return standing?.budget.daily?.spentUsd;
};

// The report is always the WHOLE list of turns: a request that finishes late, one that still grows, or one that comes in the middle
// must be counted once and in full (the money of a request already counted never falls, and is never counted twice).
const small = (n: number, input = 100_000): TurnUsage => ({ ...turn(n), inputTokens: input });
const LATE_AND_GROWN: readonly { readonly what: string; readonly next: readonly TurnUsage[]; readonly usd: number }[] =
  [
    { what: 'the last request grew', next: [small(1), small(2), small(3, 1_000_000)], usd: 3.6 },
    {
      what: 'a request in the middle finished late',
      next: [small(1), { ...small(2, 1_000_000), at: stamp(11.5) }, small(3), small(4)],
      usd: 3.9,
    },
    { what: 'one more request came', next: [small(1), small(2), small(3), small(4)], usd: 1.2 },
  ];
for (const { what, next, usd } of LATE_AND_GROWN) {
  test(`a tool's report changes after it was counted (${what}): the amount is the true one, once`, async () => {
    const w = await boot([{ id: 'running', state: 'working', turns: [small(1), small(2), small(3)] }]);
    try {
      const before = await tick(w, 4);
      expect(before).toBeCloseTo(0.9, 2);
      w.fake.setTurnUsage(ferretId('running'), next);
      expect(await tick(w, 5)).toBeCloseTo(usd, 2);
    } finally {
      await w.h.stop();
    }
  }, 60_000);
}

test('a ferret’s usage report is read once a minute however many readers ask, and two asks at one moment share one', async () => {
  const w = await boot([{ id: 'running', state: 'working', turns: [small(1)] }]);
  try {
    let reads = 0;
    const real = w.fake.turnUsage.bind(w.fake);
    Object.assign(w.fake, {
      turnUsage: async (ferret: FerretId, since?: TurnUsage['at']) => {
        reads += 1;
        return await real(ferret, since);
      },
    });
    await tick(w, 4, 10_000);
    reads = 0;
    // Five minutes of the budget's own 10-second ticks: at most one read a minute.
    await tick(w, 30, 10_000);
    expect(reads).toBeLessThanOrEqual(6);
    // Five Context requests at one moment cost at most ONE more.
    reads = 0;
    const path = `/v1/ferrets/${ferretId('running')}/context`;
    await Promise.all([1, 2, 3, 4, 5].map(async () => await w.h.request('GET', path)));
    expect(reads).toBeLessThanOrEqual(1);
    // A change of state (it ended) drops the kept report: the last word is read at once.
    reads = 0;
    w.fake.add({
      id: ferretId('running'),
      name: 'running',
      harness: 'opencode',
      state: 'stopped',
      login: 'work',
      createdAt: stamp(0),
      stateAt: stamp(9_999),
    });
    await w.h.request('GET', path);
    expect(reads).toBeGreaterThanOrEqual(1);
  } finally {
    await w.h.stop();
  }
}, 120_000);

// READ TO ITS END and EXACT are two different things: a cache write with no split is priced as the cheaper one, so the amount is a
// floor ("at least") for good, but the ferret is FINISHED: after its stop it is read once to its end, and never asked for again.
test('a STOPPED ferret with a cache write is read to its end once, then never again, and its amount stays "at least"', async () => {
  const w = await boot([
    {
      id: 'done',
      state: 'stopped',
      turns: [
        { ...turn(1), cacheWriteTokens: 1_000_000 },
        { ...turn(2), cacheWriteTokens: 1_000_000 },
      ],
    },
  ]);
  try {
    let reads = 0;
    const real = w.fake.turnUsage.bind(w.fake);
    Object.assign(w.fake, {
      turnUsage: async (ferret: FerretId, since?: TurnUsage['at']) => {
        reads += 1;
        return await real(ferret, since);
      },
    });
    // The first ticks read it to its end after the stop.
    await tick(w, 6, 600_000);
    reads = 0;
    // Five hours more: nothing asked for again, and the amount is still a floor.
    const spent = await tick(w, 30, 600_000);
    expect(reads).toBe(0);
    expect(spent).toBeCloseTo(2 * 18.75, 2);
    expect((await w.standing())?.budget.partial).toBe(true);
  } finally {
    await w.h.stop();
  }
}, 120_000);

// A stopped ferret read at a moment its login history cannot be read puts its money on no login: that read must not settle it, or the
// money stays gone until the ferret runs again. It is read again once the history can be read, and the money comes back.
test('a stopped ferret read while its login history is unreadable is not settled: the money comes back', async () => {
  const requests = (n: number): TurnUsage[] =>
    Array.from({ length: n }, (_unused, k) => ({ ...turn(k + 1), inputTokens: 1_000, cacheWriteTokens: 10 }));
  const w = await boot([{ id: 'ferret', state: 'working', turns: requests(3) }]);
  try {
    await tick(w, 4);
    const [summary] = await w.fake.list();
    if (summary === undefined) throw new Error('no ferret');
    // It spends 7 more requests and stops; the next read finds its login history unreadable (the fake answers none).
    await w.h.clock.advance(20_000);
    w.fake.setTurnUsage(ferretId('ferret'), requests(10));
    w.fake.add({
      ...summary,
      state: 'stopped',
      stateAt: instantFromEpochMs(Date.parse(String(w.h.clock.now()))),
    } as never);
    const history = w.fake.loginTimeline.bind(w.fake);
    Object.assign(w.fake, { loginTimeline: async () => undefined });
    await tick(w, 2);
    Object.assign(w.fake, { loginTimeline: history });
    // The history reads again: within 20 minutes the money of all ten requests ($0.03, shown to the cent) is on its login.
    expect(await tick(w, 20)).toBeCloseTo(0.03, 2);
    // Counted as ten requests: the amount alone is shown to the cent.
    expect((await w.standing())?.budget.requests).toBe(10);
  } finally {
    await w.h.stop();
  }
}, 120_000);

// The Insights index re-counts finished ferrets in the background, through a reader and a cache of its OWN: a recount of hundreds must
// never hold back the figure or the stop of a running ferret.
test('a recount of 200 finished ferrets does not hold back the hard stop of a running one', async () => {
  const finished: Spec[] = Array.from({ length: 200 }, (_unused, k) => ({
    id: `old-${String(k)}`,
    state: 'stopped' as const,
    login: 'elsewhere',
    turns: [turn(1), turn(2)],
  }));
  const w = await boot([...finished, { id: 'running', state: 'working', turns: [turn(1), turn(2)] }]);
  try {
    // The recount starts and is NOT awaited; the budget ticks meanwhile, twice.
    let done = false;
    const recount = w.h.runJob('usage-ingest').finally(() => {
      done = true;
    });
    for (let round = 0; round < 2; round += 1) {
      await w.h.clock.advance(60_000);
      await w.h.runJob('usage-budget');
      await new Promise<void>(resolve => setTimeout(resolve, 80));
    }
    // Two checks: the running ferret ($30, past the $20 hard limit) is stopped though the recount is still going or has only just ended.
    expect(w.fake.stops.map(stop => stop.ferret)).toEqual([ferretId('running')]);
    for (let turnNo = 0; turnNo < 3_000 && !done; turnNo += 1) {
      await w.h.clock.advance(0);
      await Bun.sleep(1);
    }
    await recount;
    // The recount really counted them: the 200 finished ferrets are in the index (so the test did not pass for want of work).
    const insights = await w.h.request('GET', '/v1/usage/insights');
    const indexed = /"indexedTranscriptSources":(\d+)/u.exec(JSON.stringify(insights.json()))?.[1];
    expect(Number(indexed)).toBeGreaterThanOrEqual(200);
  } finally {
    await w.h.stop();
  }
}, 180_000);

// A FINISHED ferret of a tool whose report has a cache write with no split is a floor: the index keeps its tokens and its known dollars,
// stamps the row (no new column) and says "at least"; a second pass leaves it as it is.
test('the index keeps a floor row: the scope counts it as at least, and a second pass does not read it again', async () => {
  const w = await boot([{ id: 'done', state: 'stopped', turns: [{ ...turn(1), cacheWriteTokens: 1_000_000 }] }]);
  try {
    let reads = 0;
    const real = w.fake.turnUsage.bind(w.fake);
    Object.assign(w.fake, {
      turnUsage: async (ferret: FerretId, since?: TurnUsage['at']) => {
        reads += 1;
        return await real(ferret, since);
      },
    });
    const pass = async (): Promise<void> => {
      let finished = false;
      const running = w.h.runJob('usage-ingest').finally(() => {
        finished = true;
      });
      for (let round = 0; round < 3_000 && !finished; round += 1) {
        await w.h.clock.advance(0);
        await Bun.sleep(1);
      }
      await running;
    };
    await pass();
    const answer = JSON.stringify((await w.h.request('GET', '/v1/usage/insights')).json());
    // The asked period holds one session whose figures are a floor (the scope counts it; the page shows "~at least").
    expect(answer).toMatch(/"atLeast":1[,}]/u);
    reads = 0;
    await pass();
    expect(reads).toBe(0);
  } finally {
    await w.h.stop();
  }
}, 120_000);
