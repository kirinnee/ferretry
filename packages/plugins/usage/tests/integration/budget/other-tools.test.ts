/**
 * A budget must count the tools that keep NO transcript bytes (OpenCode, Copilot, Kiro, dsh, the Ferretry harness): Conversation
 * answers `unsupported` for them, and they report what they spent only through their harness's `usage.turns` (Ferrets'
 * `turnUsage`). The daemon as wired (real Usage plugin, real Conversation, the background reader of the folds, the budget and
 * its tick): a ferret of such a tool past the hard limit IS stopped, the login says 'at least' when a tool reports nothing at all
 * (never a clean 0), and a request on a model with no price is said, never counted as nothing.
 */
import { expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import type { FerretId, TurnUsage } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { FakeMailbox } from '@ferretry/core-mailbox/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import conversation from '@ferretry/plugin-conversation/daemon';
import type { ModelPriceCatalog } from '@ferretry/plugin-logins/contract';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { instantFromEpochMs } from '@ferretry/std';
import usage from '../../../daemon/index.ts';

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
const turn = (n: number, model: string | undefined = 'claude-sonnet-5-5'): TurnUsage => ({
  turn: n,
  at: stamp(10 + n),
  ...(model === undefined ? {} : { model }),
  inputTokens: 5_000_000,
  outputTokens: 0,
});

interface Spec {
  readonly id: string;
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
      harness: 'opencode',
      state: spec.state,
      login: 'work',
      createdAt: stamp(0),
      stateAt: stamp(50),
    });
    if (spec.turns !== undefined) fake.setTurnUsage(id, spec.turns);
    else fake.forgetTurnUsage(id);
  }
  // No `transcriptBytes` on the harness: Conversation answers 'unsupported'.
  const ferrets = Object.assign(fake, { harness: async (_id: FerretId) => ({}) as never });
  const logins = fakeLogins([sampleLogin('work')]);
  logins.setModelPrices(CATALOGS);
  const h = await testHost({
    plugins: [conversation, usage],
    clock: fixedClock(stamp(100)),
    fakes: { ferrets, logins, vault: new FakeVault(), asks: new StubAsksV2(), mailbox: new FakeMailbox() },
    config: { 'usage.yaml': { budgets: { work: { daily: { trigger: 10, hard: 20 } } }, timeZone: 'UTC' } },
  });
  type Standing = {
    budget: { level: string; measured: boolean; partial?: true; unpriced: number; daily?: { spentUsd: number } };
  };
  const standing = async (): Promise<Standing | undefined> =>
    (await h.request('GET', '/v1/usage/budgets')).json<{ budgets: Standing[] }>().budgets[0];
  /** Tick the budget until the background reader has read every ferret (the first ticks only ask for them). */
  const settle = async (rounds = 400): Promise<Standing | undefined> => {
    let last: Standing | undefined;
    for (let round = 0; round < rounds; round += 1) {
      await h.runJob('usage-budget');
      last = await standing();
      if (last?.budget.measured === true && last.budget.partial !== true) return last;
      await new Promise<void>(resolve => setTimeout(resolve, 5));
    }
    return last;
  };
  return { h, fake, settle, standing };
}

test('a ferret of a tool with no transcript bytes, past the HARD limit, IS stopped', async () => {
  // Arrange: $15 a request. The finished ferret made one, the running one two: $45, past the $20 hard limit.
  const w = await boot([
    { id: 'running', state: 'working', turns: [turn(1), turn(2)] },
    { id: 'finished', state: 'stopped', turns: [turn(1)] },
  ]);
  try {
    // Act
    const standing = await w.settle();
    // Assert: counted through the tool's own report, stopped, and the amount is the report's, never 'at least'.
    expect(standing?.budget.partial).not.toBe(true);
    expect(standing?.budget.level).toBe('over_hard');
    expect(standing?.budget.daily?.spentUsd).toBeCloseTo(45, 2);
    expect(w.fake.stops.map(stop => stop.ferret)).toEqual([ferretId('running')]);
  } finally {
    await w.h.stop();
  }
});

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

test('a request of such a tool on a model with no price is SAID, never counted as nothing', async () => {
  const w = await boot([{ id: 'running', state: 'working', turns: [turn(1), turn(2), turn(3, 'invented-model')] }]);
  try {
    const standing = await w.settle();
    expect(standing?.budget.unpriced).toBe(1);
    // The two priced requests ($30) are past the hard limit: the unpriced one does not hide that.
    expect(standing?.budget.level).toBe('over_hard');
    expect(w.fake.stops.map(stop => stop.ferret)).toEqual([ferretId('running')]);
  } finally {
    await w.h.stop();
  }
});
