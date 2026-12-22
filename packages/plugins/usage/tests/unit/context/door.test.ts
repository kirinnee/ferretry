import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import type { CallContext } from '@ferretry/kernel/contract';
import type { DaemonImplementation, Manifest } from '@ferretry/kernel/manifest';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import type { ContextEventsOptions } from '@ferretry/plugin-conversation/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { ok } from '@ferretry/std';
import type { ContextAnalysis, LiveCost } from '../../../contract/index.ts';
import usage from '../../../daemon/index.ts';
import { ended, turn as spentTurn } from '../../support/usage-host.ts';
import { call, message, result, turn, usage as usageEvent } from '../../support/context-fixtures.ts';

/** The test host admits a ferret without the credential Gate attaches; this is what says which ferret asks. */
const asGate = {
  ...usage,
  build: (ctx: Parameters<NonNullable<typeof usage.build>>[0]) => {
    const half = usage.build?.(ctx) as unknown as { routes: Record<string, (call: CallContext) => unknown> };
    const admitted = (call: CallContext & { caller?: { kind: string; id?: string } }) =>
      call.caller?.kind === 'ferret'
        ? { ...call, credential: { tokenClass: 'ferret', ferret: call.caller.id } as CallContext['credential'] }
        : call;
    const routes = Object.entries(half.routes).map(([key, handle]) => [
      key,
      (c: CallContext) => handle(admitted(c) as CallContext),
    ]);
    return { ...half, routes: Object.fromEntries(routes) };
  },
} as unknown as DaemonImplementation<Manifest>;

const PAGE = {
  v: 1 as const,
  spendFromOffset: 0,
  file: 'f',
  from: 0,
  end: 4_000,
  size: 4_000,
  events: [
    turn(1, 'started'),
    message(1, 'user', 800),
    call(2, 'c1', 'Read', '/a.ts'),
    result(3, 'c1', 12_000),
    usageEvent(4),
    turn(5, 'completed'),
  ],
};

async function boot(withEvents = true) {
  const ferrets = new FakeFerrets();
  for (const [id, parent] of [
    ['lead', undefined],
    ['helper', 'lead'],
    ['stranger', undefined],
  ] as const)
    ferrets.add({
      id: ferretId(id),
      state: id === 'helper' ? 'stopped' : 'working',
      login: 'work' as never,
      ...(parent === undefined ? {} : { parent: ferretId(parent) }),
    });
  const conversation = {
    ...fakeConversation(),
    ...(withEvents
      ? {
          events: async (_f: string, options?: ContextEventsOptions) =>
            ok(options?.from ? { ...PAGE, from: options.from, events: [] } : PAGE),
        }
      : {}),
  };
  const host = await testHost({
    plugins: [asGate],
    clock: fixedClock('2026-12-20T09:30:00.000Z'),
    fakes: {
      ferrets,
      conversation: conversation as never,
      logins: fakeLogins([sampleLogin('work'), sampleLogin('home')]),
      vault: new FakeVault(),
    },
  });
  return { host, ferrets };
}
const context = async (
  host: Awaited<ReturnType<typeof boot>>['host'],
  id: string,
  query: Record<string, string> = {},
  as?: string,
) =>
  await host.request('GET', `/v1/ferrets/${id}/context`, {
    query,
    ...(as === undefined ? {} : { as: { kind: 'ferret', id: as } }),
  });

describe('GET /v1/ferrets/:ferretId/context at the door', () => {
  test.each([
    ['a build of Conversation with no transcript read', false, 'lead', {}, undefined, 503, 'plugin_unavailable'],
    ['a scope that is neither pack nor self', true, 'lead', { scope: 'all' }, undefined, 400, 'invalid_query'],
    ['another lineage’s ferret asked by a ferret', true, 'stranger', {}, 'lead', 403, 'forbidden'],
    ['a ferret that does not exist', true, 'ghost', {}, undefined, 404, 'not_found'],
  ] as const)('refuses %s', async (_name, withEvents, id, query, as, status, code) => {
    const { host } = await boot(withEvents);
    const answer = await context(host, id, { ...query }, as);
    expect([answer.status, answer.json<{ code: string }>().code]).toEqual([status, code]);
    await host.stop();
  });

  test('a ferret reads its own pack and the helper it started, with what the helper handed back sized in tokens', async () => {
    const { host, ferrets } = await boot();
    ferrets.setSummary(ferretId('helper'), 'x'.repeat(2_000));
    const view = (await context(host, 'lead', {}, 'lead')).json<ContextAnalysis>();
    expect(view.members.map(row => String(row.id))).toEqual(['lead', 'helper']);
    expect(view.subFerrets).toMatchObject([{ ferret: 'helper', parent: 'lead', result: { tokens: 500 } }]);
    await host.stop();
  });

  test('compares with the ended packs the machine has indexed, and says how many there are', async () => {
    const { host, ferrets } = await boot();
    ended(ferrets, 'old-a', [spentTurn('2026-12-16T09:30:00.000Z')]);
    ended(ferrets, 'old-b', [spentTurn('2026-12-16T09:40:00.000Z')]);
    await host.runJob('usage-ingest');
    const view = (await context(host, 'lead', { scope: 'self' })).json<ContextAnalysis>();
    expect(view.compare).toEqual({ status: 'not-enough', packs: 2, needed: 5 });
    await host.stop();
  });

  test('books calls to the sign-in the ferret was on at the time, from the launch history Ferrets keeps', async () => {
    const { host, ferrets } = await boot();
    ferrets.setLoginTimeline(ferretId('lead'), {
      first: 'work' as never,
      changes: [
        { at: '2026-12-20T09:00:03.000Z' as never, login: 'home' as never },
        { at: 'not a time' as never, login: 'work' as never },
      ],
      transcripts: 1,
      launches: 1,
    });
    await context(host, 'lead', { scope: 'self' });
    let cost = (await host.request('GET', '/v1/usage/cost')).json<LiveCost>();
    for (let tries = 0; tries < 50 && cost.coverage.pending > 0; tries += 1) {
      await Bun.sleep(10);
      cost = (await host.request('GET', '/v1/usage/cost')).json<LiveCost>();
    }
    expect(Object.fromEntries(cost.logins.map(row => [row.id, row.windows['24h'].calls]))).toEqual({
      home: 1,
      work: 2,
    });
    await host.stop();
  });
});
