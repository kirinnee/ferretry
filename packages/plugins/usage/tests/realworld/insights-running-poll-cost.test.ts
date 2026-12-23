/**
 * What the running ferrets add to ONE whole poll of the Insights page: the page's own 30-day read (`readMachineWindow`, 32 to 62
 * requests) over the REAL route, with 60 running ferrets whose figures the cache holds and 3,000 ended rows spread over the 30 days,
 * with `running=true` on every request and without. The two kinds of poll are interleaved so a slow moment hits both alike; the median
 * of each is printed, with the requests of a poll and the longest single request (the longest the daemon's loop is held by the poll).
 * The only assertion is a ceiling a poll must never reach, not a promise about the machine it runs on: the numbers are for the PR text.
 */
import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import type { ContextEventPage } from '@ferretry/plugin-conversation/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { type Instant, ok } from '@ferretry/std';
import type { AnalyticsResponse } from '../../contract/index.ts';
import { LiveCostSchema } from '../../contract/index.ts';
import { analyticsRangeDays } from '../../app/features/analytics/analytics-overview.ts';
import { readMachineWindow } from '../../app/features/analytics/analytics-overview-load.ts';
import usage from '../../daemon/index.ts';
import { message, turn, usage as usageEvent } from '../support/context-fixtures.ts';

const PAGE: ContextEventPage = {
  v: 1,
  spendFromOffset: 0,
  file: 'file-1',
  checkpoint: 'prefix-1',
  from: 0,
  end: 4_000,
  size: 4_000,
  events: [turn(1, 'started'), message(1, 'user', 800), usageEvent(4, { messageId: 'm1' }), turn(5, 'completed')],
};
const NOW = '2026-11-06T09:00:00.000Z';
const DAY_MS = 86_400_000;
const median = (values: readonly number[]): number =>
  [...values].sort((x, y) => x - y)[Math.floor(values.length / 2)] ?? Number.NaN;

describe('what the running ferrets add to one whole poll of the page', () => {
  test('60 running ferrets and 3,000 ended rows over 30 days: one 30-day poll with and without running=true', async () => {
    const ferrets = new FakeFerrets();
    for (let n = 0; n < 3_000; n += 1) {
      const created = new Date(Date.parse(NOW) - (1 + (n % 29)) * DAY_MS - (n % 20) * 3_600_000).toISOString();
      ferrets.add({
        id: ferretId(`end-${String(n)}`),
        state: 'stopped',
        login: 'work',
        createdAt: created as Instant,
        stateAt: new Date(Date.parse(created) + 3_600_000).toISOString() as Instant,
      });
    }
    for (let n = 0; n < 60; n += 1)
      ferrets.add({
        id: ferretId(`run-${String(n)}`),
        state: 'working',
        login: 'work',
        createdAt: new Date(Date.parse(NOW) - (n % 20) * DAY_MS - 3_600_000).toISOString() as Instant,
      });
    const conversation = {
      ...fakeConversation(),
      events: async (_ferret: string, options?: { from?: number }) =>
        ok(options?.from === undefined || options.from === 0 ? PAGE : { ...PAGE, from: options.from, events: [] }),
    };
    const h = await testHost({
      plugins: [usage],
      gate: new StandInAdmission(() => ownerStanding()),
      fakes: {
        gate: new FakeGate(),
        ferrets,
        conversation,
        logins: fakeLogins([sampleLogin('work')]),
        vault: new FakeVault(),
      },
    });
    await h.runJob('usage-ingest');
    // The cost route fills the cache the running rows are made from, as the page's own beside-read does.
    let cost = LiveCostSchema.parse((await h.request('GET', '/v1/usage/cost')).json());
    for (let tries = 0; tries < 600 && cost.coverage.pending > 0; tries += 1) {
      await new Promise(resolve => setTimeout(resolve, 10));
      cost = LiveCostSchema.parse((await h.request('GET', '/v1/usage/cost')).json());
    }

    const days = analyticsRangeDays(30, new Date(NOW), 'UTC');
    const poll = async (running: boolean) => {
      let requests = 0;
      let longest = 0;
      let inRoute = 0;
      const started = performance.now();
      const read = async (query: string): Promise<AnalyticsResponse> => {
        const at = performance.now();
        const answer = await h.request('GET', '/v1/usage/insights', {
          query: { q: query, ...(running ? { running: 'true' } : {}) },
        });
        const took = performance.now() - at;
        expect(answer.status).toBe(200);
        requests += 1;
        inRoute += took;
        longest = Math.max(longest, took);
        return answer.json<AnalyticsResponse>();
      };
      const window = await readMachineWindow(read, days, { daemonId: 'd1', name: 'studio' });
      return { ms: performance.now() - started, inRoute, longest, requests, rows: window.rows.length };
    };

    await poll(true);
    await poll(false);
    const withRunning: Awaited<ReturnType<typeof poll>>[] = [];
    const without: Awaited<ReturnType<typeof poll>>[] = [];
    for (let n = 0; n < 7; n += 1) {
      withRunning.push(await poll(true));
      without.push(await poll(false));
    }
    const line = (name: string, each: typeof withRunning): string =>
      `${name}: ${String(each[0]?.requests)} requests, ${String(each[0]?.rows)} rows, one poll median ${median(each.map(x => x.ms)).toFixed(0)} ms (daemon route ${median(each.map(x => x.inRoute)).toFixed(0)} ms, longest single request ${median(each.map(x => x.longest)).toFixed(0)} ms)`;
    console.log(
      `INSIGHTS POLL 30 days, 60 running and 3000 ended rows\n${line('with running=true', withRunning)}\n${line('without running', without)}`,
    );
    expect(median(withRunning.map(x => x.ms))).toBeLessThan(30_000);
    await h.stop();
  }, 600_000);
});
