/**
 * `GET /v1/usage/insights/commands` over the REAL Usage daemon half: the real index, the real command store, the real filler job
 * and the real Context reader on a fake conversation. What the tests ask is that the period holds exactly the sessions the
 * overview counts for the same days in the same zone, that its dollars are the Context page's, and that a ferret reads no more
 * than it does today.
 */
import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { FakeGate, ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import type { ContextEventPage, ContextEventsOptions } from '@ferretry/plugin-conversation/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import type { ModelPriceCatalog } from '@ferretry/plugin-logins/contract';
import { type Instant, ok } from '@ferretry/std';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { type CommandInsights, type ContextAnalysis } from '../../contract/index.ts';
import usage from '../../daemon/index.ts';
import { COMMAND_COSTS_JOB } from '../../daemon/jobs/command-costs.ts';
import { message, result, call, turn, usage as usageEvent } from '../support/context-fixtures.ts';

/** The one model every invented request ran on, priced so a dollar figure is a real number and not an empty one. */
const CATALOGS: readonly ModelPriceCatalog[] = [
  {
    id: 'anthropic',
    claude: {
      models: [
        {
          id: 'sonnet-x',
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

const NOW = '2026-12-20T09:30:00.000Z';
const CALLER = 'x-test-caller';

const pageOf = (inputTokens: number): ContextEventPage => ({
  v: 1,
  spendFromOffset: 0,
  file: 'file-1',
  checkpoint: 'prefix-1',
  from: 0,
  end: 4_000,
  size: 4_000,
  events: [
    turn(1, 'started'),
    message(1, 'user', 800),
    call(2, 'c1', 'Read', '/work/app/a.ts'),
    result(3, 'c1', 12_000),
    usageEvent(4, { input: inputTokens }),
    turn(5, 'completed'),
  ],
});

/**
 * Four ended sessions around midnight in Singapore (UTC+8): `early` and `late` start on 12-01 and 12-03 in both zones, the two
 * in the middle start on 12-02 in one zone and not in the other. `lead` owns `helper`; `stranger` is nobody's.
 */
const SESSIONS = [
  { id: 'lead', createdAt: '2026-12-02T15:59:00.000Z' },
  { id: 'helper', parent: 'lead', createdAt: '2026-12-01T16:30:00.000Z' },
  { id: 'stranger', createdAt: '2026-12-02T16:00:00.000Z' },
  { id: 'late', createdAt: '2026-12-03T10:00:00.000Z' },
] as const;

async function boot() {
  const ferrets = new FakeFerrets();
  for (const session of SESSIONS)
    ferrets.add({
      id: ferretId(session.id),
      state: 'stopped',
      login: 'work',
      cause: { kind: 'completed' },
      createdAt: session.createdAt as Instant,
      stateAt: NOW as Instant,
      ...('parent' in session ? { parent: ferretId(session.parent) } : {}),
    });
  const conversation = {
    ...fakeConversation(),
    // Read on from where the last read stopped: nothing more was written.
    events: async (ferret: string, options?: ContextEventsOptions) => {
      const page = pageOf(1_000 + 100 * ferret.length);
      return ok(options?.from === undefined || options.from === 0 ? page : { ...page, from: options.from, events: [] });
    },
  };
  const logins = fakeLogins([sampleLogin('work')]);
  logins.setModelPrices(CATALOGS);
  const host = await testHost({
    plugins: [usage],
    clock: fixedClock(NOW),
    gate: new StandInAdmission(request => {
      const caller = request.headers.get(CALLER);
      return caller === null ? ownerStanding() : ferretStanding(caller as FerretId);
    }),
    fakes: {
      gate: new FakeGate(),
      ferrets,
      conversation,
      logins,
      vault: new FakeVault(),
    },
  });
  await host.runJob('usage-ingest');
  await host.runJob(COMMAND_COSTS_JOB);
  const commands = async (query: Record<string, string>, caller?: string) =>
    await host.request('GET', '/v1/usage/insights/commands', {
      query,
      ...(caller === undefined ? {} : { headers: { [CALLER]: caller } }),
    });
  /** The sessions the overview counts for the same days: its own range, on its own clock. */
  const overview = async (from: string, to: string, timeZone: string, caller?: string): Promise<string[]> => {
    const answer = await host.request('GET', '/v1/usage/insights', {
      query: { q: `{} [${from}..${to}]`, tz: timeZone },
      ...(caller === undefined ? {} : { headers: { [CALLER]: caller } }),
    });
    return answer
      .json<{ results: { id: string }[] }>()
      .results.map(row => row.id)
      .sort();
  };
  return { host, commands, overview, ferrets };
}

describe('GET /v1/usage/insights/commands', () => {
  test('counts the sessions the overview counts, on the same days in each zone', async () => {
    const { host, commands, overview } = await boot();
    for (const zone of ['UTC', 'Asia/Singapore', 'America/Los_Angeles']) {
      const answer = await commands({ from: '2026-12-02', to: '2026-12-02', tz: zone });
      const sameDays = await overview('2026-12-02', '2026-12-02', zone);
      expect(answer.status).toBe(200);
      expect(answer.json<CommandInsights>().sessions).toEqual({ counted: sameDays.length, notCounted: 0 });
    }
    // The two zones really do disagree about the two middle sessions, so the check above is not a coincidence.
    expect((await overview('2026-12-02', '2026-12-02', 'UTC')).sort()).toEqual(['lead', 'stranger']);
    expect((await overview('2026-12-02', '2026-12-02', 'Asia/Singapore')).sort()).toEqual(['helper', 'lead']);
    await host.stop();
  });

  test('adds up the Context page’s own input dollars for the sessions of the period', async () => {
    const { host, commands } = await boot();
    const answer = (await commands({ from: '2026-12-01', to: '2026-12-03', tz: 'UTC' })).json<CommandInsights>();
    let input = 0;
    for (const id of ['lead', 'helper', 'stranger', 'late'])
      input += (
        await host.request('GET', `/v1/ferrets/${id}/context`, { query: { scope: 'self' } })
      ).json<ContextAnalysis>().commands.inputUsdMicros;
    expect(answer).toMatchObject({
      v: 1,
      from: '2026-12-01',
      to: '2026-12-03',
      sessions: { counted: 4, notCounted: 0 },
    });
    expect(input).toBeGreaterThan(0);
    expect(answer.cost.inputUsdMicros).toBe(input);
    await host.stop();
  });

  test('a ferret reads its own lineage only: no more sessions, none of the others’ dollars', async () => {
    const { host, commands, overview } = await boot();
    const query = { from: '2026-12-01', to: '2026-12-03', tz: 'UTC' };
    const owner = (await commands(query)).json<CommandInsights>();
    const lead = (await commands(query, 'lead')).json<CommandInsights>();
    const helper = (await commands(query, 'helper')).json<CommandInsights>();
    const stranger = (await commands(query, 'unrelated')).json<CommandInsights>();

    expect(owner.sessions.counted).toBe(4);
    expect(lead.sessions).toEqual({ counted: 2, notCounted: 0 });
    expect((await overview('2026-12-01', '2026-12-03', 'UTC', 'lead')).length).toBe(2);
    expect(helper.sessions).toEqual({ counted: 1, notCounted: 0 });
    expect(stranger).toMatchObject({ sessions: { counted: 0, notCounted: 0 }, cost: { inputUsdMicros: 0 } });
    await host.stop();
  });

  test('a ferret that is revived leaves the figure, and counts again from its new ending once it has stopped again', async () => {
    const { host, commands, ferrets } = await boot();
    const query = { from: '2026-12-01', to: '2026-12-03', tz: 'UTC' };
    const sessions = async () => (await commands(query)).json<CommandInsights>().sessions;
    expect(await sessions()).toEqual({ counted: 4, notCounted: 0 });

    ferrets.setState(ferretId('stranger'), 'working');
    await host.runJob('usage-ingest');
    expect(await sessions()).toEqual({ counted: 3, notCounted: 0 });

    ferrets.add({
      id: ferretId('stranger'),
      state: 'stopped',
      login: 'work',
      cause: { kind: 'completed' },
      createdAt: '2026-12-02T16:00:00.000Z' as Instant,
      stateAt: '2026-12-20T10:30:00.000Z' as Instant,
    });
    await host.runJob('usage-ingest');
    expect(await sessions()).toEqual({ counted: 3, notCounted: 1 });
    await host.runJob(COMMAND_COSTS_JOB);
    expect(await sessions()).toEqual({ counted: 4, notCounted: 0 });
    await host.stop();
  });

  test('a ferret that was purged is in no figure, and its sessions are not counted as missing', async () => {
    const { host, commands, ferrets } = await boot();
    const query = { from: '2026-12-01', to: '2026-12-03', tz: 'UTC' };
    const list = ferrets.list.bind(ferrets);
    ferrets.list = async filter => (await list(filter)).filter(ferret => ferret.id !== ferretId('late'));

    await host.runJob('usage-ingest');

    expect((await commands(query)).json<CommandInsights>().sessions).toEqual({ counted: 3, notCounted: 0 });
    await host.stop();
  });

  test('refuses what it cannot answer: a missing, reversed, repeated or too long range, an unknown zone or parameter', async () => {
    const { host, commands } = await boot();
    const bad = async (query: Record<string, string>) => (await commands(query)).status;
    expect(await bad({ to: '2026-12-02' })).toBe(400);
    expect(await bad({ from: '2026-12-02', to: '2026-12-01' })).toBe(400);
    expect(await bad({ from: '2026-02-30', to: '2026-03-01' })).toBe(400);
    expect(await bad({ from: '2026-12-01', to: '2026-12-02', tz: 'Mars/Olympus' })).toBe(400);
    expect(await bad({ from: '2026-12-01', to: '2026-12-02', q: 'x' })).toBe(400);
    // 366 days is the most; 367 is one too many.
    expect(await bad({ from: '2025-12-01', to: '2026-12-01' })).toBe(200);
    expect(await bad({ from: '2025-11-30', to: '2026-12-01' })).toBe(400);
    await host.stop();
  });
});
