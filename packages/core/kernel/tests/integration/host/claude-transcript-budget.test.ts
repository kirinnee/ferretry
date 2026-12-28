import { randomUUID } from 'node:crypto';
import { expect, test } from 'bun:test';
import { fakeLogins, sampleLogin } from '../../../../../plugins/logins/contract/testing/index.ts';
import { StubAsksV2 } from '../../../../asks/contract/testing/v2.ts';
import { RUNTIME_START_KEY, RuntimeStart, Logins, Runners } from '../../../../ferrets/contract/index.ts';
import { FakeLoginKind, FakeRunner, FakeRuntimeStart } from '../../../../ferrets/contract/testing/index.ts';
import { FakeGate, ownerStanding, StandInAdmission } from '../../../../gate/contract/testing/index.ts';
import { type SecretName } from '../../../../vault/contract/index.ts';
import { FakeVault } from '../../../../vault/contract/testing/index.ts';
import { definePlugin, implementDaemon } from '../../../manifest/index.ts';
import { daemonImplementations } from '../../../src/generated/plugins.ts';
import { testHost } from '../../../testing/index.ts';

/**
 * M4 / audit A fix 1, the plan's turn-budget case: the REAL Ferrets, Claude Code harness, Conversation and Usage halves,
 * as the generated registry builds them, over a fixture Claude transcript in the shared history pool (Claude writes through the home's projects link). The transcript's
 * `usage` records (1200 input, 300 output tokens on a priced model) are read by the REAL Conversation (the reader Context's fold
 * and the budget count through), handed to Usage as cost cells, priced from the owner's catalog, and a daily budget below that figure TRIPS: the login is paused
 * and a new start on it is refused. Before the transcript exists the same budget is not reached, so the pause is the
 * transcript's doing. Fixture values only; no real credential, binary or owner state.
 */

const real = (id: string) => {
  const found = daemonImplementations.find(implementation => implementation.manifest.id === id);
  if (found === undefined) throw new Error(`the generated registry has no ${id} half`);
  return found;
};

const MODEL = 'claude-sonnet-4-5';
const FOLDER = '/work/project';
/** $3 per million input tokens, $15 per million output tokens, in USD micros per million tokens. */
const RATE = {
  pricingKey: 'anthropic:claude-sonnet-4-5@2026-01-01',
  modelId: MODEL,
  aliases: [],
  provider: 'anthropic',
  currency: 'USD',
  rates: {
    input: 3_000_000,
    output: 15_000_000,
    cachedInput: 300_000,
    cacheWrite: 3_750_000,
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
} as const;

const world = async () => {
  const runner = new FakeRunner();
  const vault = new FakeVault();
  await vault.put('LOGIN_WORK' as SecretName, 'fixture-not-a-credential');
  const host = await testHost({
    everyDirectory: true,
    plugins: [
      real('ferrets'),
      // The budget counts what Context reads from the transcript, through the real Conversation (built before Usage, which needs it).
      real('mailbox'),
      real('conversation'),
      real('usage'),
      real('claude-code'),
      // The login kind that holds "work" (the real Logins half needs the machine's sign-in files; this is its provider only).
      implementDaemon(
        definePlugin({
          id: 'logins',
          title: 'Logins (fake kind)',
          version: '5.0.0',
          api: 5,
          core: false,
          kinds: [],
          hooks: { takes: [{ hook: Logins, key: 'api-key' }] },
        }),
        { build: () => ({ hooks: { 'logins:api-key': new FakeLoginKind('api-key', ['work']) } }) },
      ),
      // Runtimes' `runtime.start`: a start that names a login is checked there (a stand-in that lets every login through).
      implementDaemon(
        definePlugin({
          id: 'runtimes',
          title: 'Runtimes (fake)',
          version: '5.0.0',
          api: 5,
          core: false,
          kinds: [],
          hooks: { takes: [{ hook: RuntimeStart, key: RUNTIME_START_KEY }] },
        }),
        { build: () => ({ hooks: { 'runtime.start:runtimes': new FakeRuntimeStart() } }) },
      ),
      implementDaemon(
        definePlugin({
          id: 'terminals',
          title: 'Terminals (fake)',
          version: '5.0.0',
          api: 5,
          core: false,
          kinds: [],
          hooks: { takes: [{ hook: Runners, key: 'tmux' }] },
        }),
        { build: () => ({ hooks: { 'runners:tmux': runner } }) },
      ),
    ],
    gate: new StandInAdmission(() => ownerStanding()),
    // A `claude` that answers `--version`, and the facts the harness asks the host for. Nothing real is started.
    spawn: (program, args) => {
      const done = (stdout: string) => ({ exitCode: 0, signal: null, stdout, stderr: '' });
      if (program === 'printenv') return done('/home/fixture\n');
      if (program === 'uname') return done('Linux\n');
      if (program === 'which') return done('/usr/local/bin/claude\n');
      if (args.includes('--version')) return done('2.1.220 (Claude Code)\n');
      return done('');
    },
    // A daily limit far below what the fixture transcript costs ($0.0036 + $0.0045 = $0.0081).
    config: { 'usage.yaml': { budgets: { work: { daily: { trigger: 0.001 } } } } },
    fakes: {
      gate: new FakeGate(),
      vault,
      asks: new StubAsksV2(),
      logins: fakeLogins([sampleLogin('work')]),
    },
  });
  host.state('usage').files.set('pricing.json', JSON.stringify({ format: 1, catalog: [RATE], sources: [] }));
  return { host, runner };
};

test('M4 a Claude transcript with spend trips the daily budget; the same ferret with none does not', async () => {
  const { host } = await world();
  try {
    const started = await host.request('POST', '/v1/ferrets', {
      headers: { 'x-fy-request-id': randomUUID() },
      body: { folder: FOLDER, login: 'work' },
    });
    expect([started.status, started.body]).toEqual([201, expect.any(String)]);
    const { id } = started.json<{ id: string }>();

    // The real harness wrote the conversation binding at launch; the transcript is named by it, never found by guessing.
    const binding = JSON.parse(host.rootText('agent-homes', `${id}/conversation.json`) ?? '{}') as { id?: string };
    expect(typeof binding.id).toBe('string');

    // No transcript yet: nothing spent, so the budget is not reached (the baseline the trip is measured against).
    await host.runJob('usage-restore');
    await host.runJob('usage-budget');
    const before = (await host.request('GET', '/v1/usage/budgets')).json<{ budgets: { pause?: unknown }[] }>();
    expect(before.budgets).toHaveLength(1);
    expect(before.budgets[0]?.pause).toBeUndefined();

    // Claude writes through its projects link into the pool; fixture injection must name that real destination.
    const at = host.clock.now();
    const record = (inputTokens: number, outputTokens: number) =>
      JSON.stringify({
        type: 'assistant',
        uuid: randomUUID(),
        timestamp: at,
        message: {
          id: `request-${randomUUID()}`,
          model: MODEL,
          content: [{ type: 'text', text: 'ok' }],
          // A real Claude request states its cache fields; without them the reader calls the usage incomplete.
          usage: {
            input_tokens: inputTokens,
            output_tokens: outputTokens,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
            cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 },
          },
        },
      });
    host
      .state('claude-code')
      .files.set(
        `history-pool/projects/-work-project/${binding.id}.jsonl`,
        `${record(1200, 100)}\n${record(0, 300)}\n`,
      );
    // The budget counts what the background reader has read: the first check only asks it to, a later one finds the spend.
    for (let round = 0; round < 80; round += 1) {
      await host.runJob('usage-budget');
      const view = (await host.request('GET', '/v1/usage/budgets')).json<{
        budgets: { budget: { daily?: { spentUsd: number } } }[];
      }>();
      if ((view.budgets[0]?.budget.daily?.spentUsd ?? 0) > 0.001) break;
      await new Promise<void>(resolve => setTimeout(resolve, 25));
    }

    const after = (await host.request('GET', '/v1/usage/budgets')).json<{
      budgets: {
        login: string;
        pause?: { pause: { level: string; period: string } };
        budget: { daily?: { spentUsd: number }; unpriced: number; measured: boolean };
      }[];
    }>();
    // The spend is the transcript's, priced: nonzero, nothing unpriced, and the meter has measured.
    expect(after.budgets[0]?.budget).toMatchObject({ unpriced: 0, measured: true });
    expect(after.budgets[0]?.budget.daily?.spentUsd).toBeGreaterThan(0.001);
    expect(after.budgets[0]?.pause?.pause).toMatchObject({ level: 'over_trigger', period: 'daily' });

    // The pause is acted on: a new start on that login is refused, naming the pause.
    const refused = await host.request('POST', '/v1/ferrets', {
      headers: { 'x-fy-request-id': randomUUID() },
      body: { folder: FOLDER, login: 'work' },
    });
    expect(refused.status).not.toBe(201);
    expect(refused.body).toContain('paused');
  } finally {
    await host.stop();
  }
});

/** One assistant line of a Claude transcript: the model it names and what it spent. */
const spoke = (at: string, model: string, input: number, output: number): string =>
  JSON.stringify({
    type: 'assistant',
    uuid: randomUUID(),
    timestamp: at,
    message: {
      id: `request-${randomUUID()}`,
      model,
      content: [{ type: 'text', text: 'ok' }],
      usage: {
        input_tokens: input,
        output_tokens: output,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
    },
  });

/** What Insights says of a ferret that ended with these lines in its transcript: its cost in USD micros, or why it has none. */
const endedWith = async (lines: (at: string) => readonly string[]) => {
  const { host } = await world();
  try {
    const started = await host.request('POST', '/v1/ferrets', {
      headers: { 'x-fy-request-id': randomUUID() },
      body: { folder: FOLDER, login: 'work' },
    });
    expect(started.status).toBe(201);
    const { id } = started.json<{ id: string }>();
    const binding = JSON.parse(host.rootText('agent-homes', `${id}/conversation.json`) ?? '{}') as { id?: string };
    host
      .state('claude-code')
      .files.set(`history-pool/projects/-work-project/${binding.id}.jsonl`, `${lines(host.clock.now()).join('\n')}\n`);
    expect((await host.request('POST', `/v1/ferrets/${id}/stop`)).status).toBe(200);
    await host.runJob('usage-ingest');
    const answer = await host.request('GET', '/v1/usage/insights', { query: { q: '{}', session: id } });
    const { results } = answer.json<{
      results: {
        equivalentApiCostUsdMicros: number | null;
        costGap?: string | null;
        tokens: number | null;
        atLeast?: boolean;
        unpricedModel?: string;
      }[];
    }>();
    expect(results).toHaveLength(1);
    return results[0];
  } finally {
    await host.stop();
  }
};

/** 1,200 input at $3 and 400 output at $15 a million tokens, in USD micros. */
const COST = 9_600;

test('a finished Claude ferret that met a limit and an API error costs what its one model spent', async () => {
  const row = await endedWith(at => [
    spoke(at, MODEL, 1200, 100),
    spoke(at, '<synthetic>', 0, 0),
    spoke(at, '<synthetic>', 0, 0),
    spoke(at, MODEL, 0, 300),
  ]);
  expect(row).toMatchObject({ equivalentApiCostUsdMicros: COST, tokens: 1600 });
  expect(row?.costGap ?? null).toBeNull();
});

test('a finished Claude ferret whose second model has no price costs "at least" what the first spent, never a guess', async () => {
  const row = await endedWith(at => [spoke(at, MODEL, 1200, 100), spoke(at, 'claude-opus-4-5', 0, 300)]);
  // 1,200 input at $3 and 100 output at $15 a million: the 300 of the second model are counted as tokens, not in dollars.
  expect(row).toMatchObject({
    equivalentApiCostUsdMicros: 5_100,
    tokens: 1600,
    atLeast: true,
    unpricedModel: 'claude-opus-4-5',
  });
});

test('a finished Claude ferret none of whose models has a price has no price, never "at least $0"', async () => {
  const row = await endedWith(at => [spoke(at, 'claude-opus-4-5', 1200, 100), spoke(at, 'claude-haiku-4-5', 0, 300)]);
  expect(row).toMatchObject({ equivalentApiCostUsdMicros: null, tokens: 1600, costGap: 'unknown_pricing_model' });
  expect(row?.atLeast).toBeUndefined();
});
