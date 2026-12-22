import type { Database } from 'bun:sqlite';
import type { FerretSummary, TurnUsage } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import type { CallContext } from '@ferretry/kernel/contract';
import type { DaemonImplementation, Manifest } from '@ferretry/kernel/manifest';
import { fixedClock, type TestHostOptions, testHost } from '@ferretry/kernel/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import type { Instant } from '@ferretry/std';
import type { AnalyticsPricingRate, AnalyticsRawSession, AnalyticsResponse } from '../../contract/index.ts';
import usage from '../../daemon/index.ts';

type Hooks = Readonly<Record<string, (input: unknown) => unknown>>;
let hooks: Hooks = {};

/** The test host admits a ferret without the credential Gate attaches, and that is what says which ferret asks. */
const asGate = {
  ...usage,
  build: (ctx: Parameters<NonNullable<typeof usage.build>>[0]) => {
    const half = usage.build?.(ctx) as unknown as {
      routes: Record<string, (call: CallContext) => unknown>;
      hooks: Hooks;
    };
    hooks = half.hooks;
    const admitted = (call: CallContext & { caller?: { kind: string; id?: string } }) =>
      call.caller?.kind === 'ferret'
        ? { ...call, credential: { tokenClass: 'ferret', ferret: call.caller.id } as CallContext['credential'] }
        : call;
    const routes = Object.entries(half.routes).map(([key, handle]) => [
      key,
      (call: CallContext) => handle(admitted(call) as CallContext),
    ]);
    return { ...half, routes: Object.fromEntries(routes) };
  },
} as unknown as DaemonImplementation<Manifest>;

export const NOW = '2026-12-16T12:00:00.000Z';

export async function usageAt(options: Partial<TestHostOptions> = {}, now = NOW) {
  const ferrets = new FakeFerrets();
  const logins = fakeLogins([sampleLogin('work'), sampleLogin('home')]);
  const host = await testHost({
    plugins: [asGate],
    clock: fixedClock(now),
    ...options,
    fakes: { ferrets, conversation: fakeConversation(), logins, vault: new FakeVault() },
  });
  return { host, ferrets, logins, hooks };
}

/** One turn at `at`: 1,000 tokens in and 100 out unless it says otherwise. */
export const turn = (at: string, more: Partial<TurnUsage> = {}): TurnUsage => ({
  turn: 1,
  at: at as Instant,
  model: 'claude-opus-5',
  inputTokens: 1_000,
  outputTokens: 100,
  ...more,
});

/** A ferret that ran and stopped on the day of `NOW`; `turns` is `undefined` when its harness cannot be read. */
export function ended(
  ferrets: FakeFerrets,
  name: string,
  turns: readonly TurnUsage[] | undefined,
  more: Partial<FerretSummary> = {},
): void {
  const id = ferretId(name);
  ferrets.add({
    id,
    state: 'stopped',
    login: 'work' as FerretSummary['login'] & string,
    createdAt: '2026-12-16T09:00:00.000Z' as Instant,
    stateAt: '2026-12-16T10:00:00.000Z' as Instant,
    cause: { kind: 'completed' },
    ...more,
  });
  if (turns === undefined) ferrets.forgetTurnUsage(id);
  else ferrets.setTurnUsage(id, turns);
}

/** $15 in, $75 out, $1.50 cache read and $20 cache write, per million tokens. */
export const rate = (more: Partial<AnalyticsPricingRate> = {}): AnalyticsPricingRate => ({
  pricingKey: 'opus',
  modelId: 'claude-opus-5',
  aliases: [],
  provider: 'openai',
  currency: 'USD',
  rates: {
    input: 15_000_000,
    output: 75_000_000,
    cachedInput: 1_500_000,
    cacheWrite: 20_000_000,
    cacheWrite5m: null,
    cacheWrite1h: null,
    reasoning: null,
    image: null,
    tool: null,
  },
  source: { kind: 'manual' },
  verifiedAt: '2026-12-01T00:00:00.000Z',
  validFrom: '2026-01-01T00:00:00.000Z',
  validThrough: null,
  lastSyncedAt: null,
  ...more,
});

type Host = Awaited<ReturnType<typeof usageAt>>['host'];

/** Puts rates in the owner's catalog, as Settings does. */
export async function setRates(host: Host, ...rates: readonly AnalyticsPricingRate[]): Promise<void> {
  const { catalogFingerprint } = (await host.request('GET', '/v1/usage/pricing')).json<{
    catalogFingerprint: string;
  }>();
  const answer = await host.request('PATCH', '/v1/usage/pricing', {
    body: {
      expectedCatalogFingerprint: catalogFingerprint,
      operations: rates.map(each => ({ op: 'upsert', rate: each })),
    },
  });
  if (answer.status !== 200) throw new Error(String(answer.body));
}

export async function ask(host: Host, query: Readonly<Record<string, string>>, ferret?: string) {
  const answer = await host.request('GET', '/v1/usage/insights', {
    query,
    ...(ferret === undefined ? {} : { as: { kind: 'ferret', id: ferret } }),
  });
  return { status: answer.status, body: answer.json<AnalyticsResponse & { readonly code?: string }>() };
}

/** The stored row of every session, by id. */
export async function rows(host: Host): Promise<ReadonlyMap<string, AnalyticsRawSession>> {
  const { body } = await ask(host, { q: 'cost_usd' });
  return new Map(body.kind === 'raw' ? body.results.map(row => [row.id, row]) : []);
}

/** `analytics.sqlite` as version 4 wrote it, when `input_tokens` counted cache reads for some harnesses. */
export const version4 = (
  file: Database,
  harness: string,
  counts = 'input_tokens = 1200, output_tokens = 50, tokens = 1250',
) =>
  file.exec(`UPDATE analytics_sessions SET signature = 'old', harness = '${harness}', ${counts};
    DROP TABLE analytics_metadata; PRAGMA user_version = 4`);
