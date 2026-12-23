import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { FakeVault } from '../../../../core/vault/contract/testing/index.ts';
import { fixedClock, owner, testHost } from '@ferretry/kernel/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeLogins, sampleLogin } from '../../../logins/contract/testing/index.ts';
import { RuntimeIdSchema } from '@ferretry/plugin-runtimes/contract';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { ok } from '@ferretry/std';
import usage from '../../../usage/daemon/index.ts';
import { WARDEN_STATE } from '../../contract/index.ts';
import warden from '../../daemon/index.ts';
import { daemonNotices, wardenAsks } from '../support/asks.ts';
import { waitFor } from '../support/wait-for.ts';

/**
 * THE HARD SPEND CAP, END TO END, over the real Usage and the real Warden on one host (spend-cap notices):
 * a login over its hard daily limit -> every ferret on it stopped WITH THAT REASON -> exactly ONE owner notice -> each
 * lead told ONCE (a ferret with no live lead is skipped) — and neither another tick nor a daemon restart says any of it twice.
 */

const NOW = '2026-11-07T13:00:00.000Z';
const CATALOGS = [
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
] as never;

async function world() {
  const ferrets = new FakeFerrets();
  // `boss` leads h1 and h2 (both on `work`); `solo` is on `work` with no lead; `calm` is on another login and must run on.
  ferrets.add({ id: ferretId('boss'), name: 'boss', mode: 'auto', state: 'working', login: 'home' });
  for (const id of ['h1', 'h2'])
    ferrets.add({
      id: ferretId(id),
      name: id,
      mode: 'auto',
      state: 'working',
      login: 'work',
      parent: ferretId('boss'),
    });
  ferrets.add({ id: ferretId('solo'), name: 'solo', mode: 'auto', state: 'working', login: 'work' });
  ferrets.add({ id: ferretId('calm'), name: 'calm', mode: 'auto', state: 'working', login: 'home' });
  const conversation = fakeConversation();
  // 400k output tokens at $15 per million: $6, past the $5 daily hard limit. The budget counts what Context's fold counts, read
  // from the ferret's transcript through Conversation's context events: one request, in h1's transcript only.
  const request = {
    kind: 'usage' as const,
    offset: 0,
    length: 100,
    at: '2026-11-07T10:00:00.000Z',
    messageId: 'request-1',
    cachePolicy: 'write-ttl' as const,
    model: 'sonnet-x',
    input: 0,
    output: 400_000,
    cacheRead: 0,
    cacheWrite: 0,
    cacheWrite5m: 0,
    cacheWrite1h: 0,
    reasoning: 0,
    contextTokens: 0,
    contextWindow: 200_000,
  };
  (conversation as { events: unknown }).events = async (ferret: string, options?: { readonly from?: number }) => {
    const has = ferret === 'h1';
    const from = options?.from ?? 0;
    return ok({
      v: 1,
      file: `transcript-${ferret}`,
      from,
      end: has ? 100 : 0,
      size: has ? 100 : 0,
      checkpoint: 'c',
      spendFromOffset: 0,
      events: has && from === 0 ? [request] : [],
    });
  };
  const toLeads: { readonly to: string; readonly message: string }[] = [];
  const send = conversation.send.bind(conversation);
  (conversation as { send: unknown }).send = (...args: Parameters<typeof send>) => {
    toLeads.push({ to: args[0], message: args[2].message });
    return send(...args);
  };
  const logins = fakeLogins([sampleLogin('work'), sampleLogin('home')]);
  logins.setModelPrices(CATALOGS);
  const { asks } = wardenAsks();
  const host = await testHost({
    plugins: [usage, warden],
    clock: fixedClock(NOW),
    fakes: { ferrets, conversation, logins, vault: new FakeVault(), asks },
    uses: { runtimes: fakeRuntimes(), accounts: { ownerHold: () => false }, asks },
    config: {
      'usage.yaml': { timeZone: 'UTC', budgets: { work: { daily: { hard: 5 } } } },
      'warden.yaml': { enabled: true },
    },
  });
  /** One Usage tick, then one Warden pass, whose (unawaited) drain sends what was recorded for the leads. */
  const tick = async (on = host): Promise<void> => {
    await on.runJob('usage-budget');
    await on.request('POST', '/v1/warden/run', {
      body: { spawn: false },
      as: owner(),
      headers: { 'x-fy-request-id': crypto.randomUUID() },
    });
    // The drain runs after the run answers: let it finish (a delivery is a few turns of the event loop).
    for (let turn = 0; turn < 50; turn += 1) await new Promise(resolve => setTimeout(resolve, 2));
  };
  /** Ticks until `done`: the first tick only ASKS the background reader for the transcripts, a later one finds the spend. */
  const tickUntil = async (done: () => boolean | Promise<boolean>, on = host): Promise<void> => {
    for (let round = 0; round < 30 && !(await done()); round += 1) await tick(on);
  };
  return { host, ferrets, asks, toLeads, tick, tickUntil };
}

const hardNotices = async (asks: Awaited<ReturnType<typeof world>>['asks']) =>
  (await daemonNotices(asks)).filter(notice => notice.key.startsWith('budget:work:daily:'));

describe('the hard spend cap, end to end', () => {
  test('stops every ferret on the login with the cap as its reason, tells the owner once and each lead once', async () => {
    const { host, ferrets, asks, toLeads, tickUntil } = await world();

    await tickUntil(() => toLeads.some(sent => sent.to === 'boss'));
    await waitFor(() => toLeads.some(sent => sent.to === 'boss'), 'the lead was told');

    // Every ferret on `work` was stopped, politely, with the cap as the reason; the ferret on another login runs on.
    expect(ferrets.stops.map(stop => `${stop.ferret}:${stop.how}`).toSorted()).toEqual([
      'h1:polite',
      'h2:polite',
      'solo:polite',
    ]);
    for (const stop of ferrets.stops)
      expect(stop.reason).toBe('login spend limit: "work" is past its hard limit of $5.00 this day on this machine');
    // ONE owner notice, not one per ferret, saying the login, the limit and the way on.
    const notices = await hardNotices(asks);
    expect(notices).toHaveLength(1);
    expect(notices[0]?.title).toBe('work hit its $5.00 daily spend limit');
    // The lead of h1 and h2 is told ONCE, naming both; `solo` has no live lead, so nobody else is told.
    expect(toLeads.filter(sent => sent.to === 'boss')).toHaveLength(1);
    expect(toLeads[0]?.message).toContain('h1');
    expect(toLeads[0]?.message).toContain('h2');
    expect(toLeads[0]?.message).toContain('$5.00 daily spend limit');
    expect(toLeads.filter(sent => sent.to !== 'boss')).toEqual([]);
    await host.stop();
  });

  test('a second tick and a daemon restart say nothing twice', async () => {
    const { host, asks, toLeads, tick, tickUntil } = await world();
    await tickUntil(() => toLeads.some(sent => sent.to === 'boss'));
    const leadMessages = toLeads.length;

    await tick();
    expect(await hardNotices(asks)).toHaveLength(1);
    expect(toLeads).toHaveLength(leadMessages);

    // After the restart the meter holds nothing: it reads the past again (a few ticks) and finds the same limit, and says nothing.
    const restarted = await host.restart();
    for (let round = 0; round < 8; round += 1) await tick(restarted);
    expect(await hardNotices(asks)).toHaveLength(1);
    expect(toLeads).toHaveLength(leadMessages);
    await restarted.stop();
  });
});

describe('the Warden says a time in the zone a device really reported, over the REAL Usage', () => {
  /** The refusal of an investigation asked in an hour whose share of the cap is spent, after `report` (a device POSTing its zone, or none). */
  async function pacedRefusal(report: string | undefined): Promise<string> {
    const ferrets = new FakeFerrets();
    ferrets.add({ id: ferretId('s1'), name: 's1', mode: 'auto', state: 'working', login: 'work' });
    const runtimes = fakeRuntimes();
    const id = RuntimeIdSchema.parse('claude-default');
    runtimes.setRuntimes(
      [{ id, harness: 'claude-code', login: 'work', profile: 'default', launch: { available: true } }],
      id,
    );
    runtimes.setCatalog([
      {
        id: 'rt-1',
        name: 'claude-default',
        wrapper: 'claude-default',
        harness: 'claude',
        credential: { id: 'work' },
      } as never,
    ]);
    const { asks } = wardenAsks();
    const host = await testHost({
      plugins: [usage, warden],
      clock: fixedClock(NOW),
      fakes: {
        ferrets,
        conversation: fakeConversation(),
        logins: fakeLogins([sampleLogin('work')]),
        vault: new FakeVault(),
        asks,
      },
      uses: { runtimes, accounts: { ownerHold: () => false }, asks },
      config: { 'usage.yaml': { timeZone: 'UTC' }, 'warden.yaml': { enabled: true } },
    });
    try {
      if (report !== undefined)
        await host.request('POST', '/v1/usage/time-zone', {
          body: { timeZone: report },
          as: { kind: 'device', holder: 'dev_owner', capabilities: ['fleet.use'] },
        });
      // $0.60 spent this hour on investigations: past the $0.50 hourly share of the $2 day.
      host.state('warden').plant(
        WARDEN_STATE,
        JSON.stringify({
          format: 1,
          investigations: [
            {
              id: 'r',
              state: 'done',
              scope: 'fleet',
              origin: 'sweep',
              startedAt: NOW,
              reportPath: '/r.md',
              costUsd: 0.6,
            },
          ],
        }),
      );
      const answer = await host.request('POST', '/v1/warden/investigate', { body: { ferret: 's1' }, as: owner() });
      return JSON.stringify(answer.json());
    } finally {
      await host.stop();
    }
  }

  test('a zone a device posted words it; with none posted it is UTC, named — never the computer’s own zone', async () => {
    expect(await pacedRefusal('America/Los_Angeles')).toContain('Try again at Sat 6:00 AM PST.');
    expect(await pacedRefusal(undefined)).toContain('Try again at Sat 2:00 PM UTC.');
  });
});
