/**
 * Parity rows J-0010, J-0020, J-0028, J-0041, J-0081, J-0082, J-0086, J-0090, J-0108, J-0115, J-0124, J-0138, J-0163,
 * J-0227, J-0263, J-0264, J-0268 (docs/design/rebuild-parity.md, usage).
 */
import { describe, expect, test } from 'bun:test';
import type { LoginView } from '@ferretry/plugin-logins/contract';
import { LoginChanged } from '@ferretry/plugin-logins/contract';
import { sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { milliseconds } from '@ferretry/std';
import { InsightsChanged } from '../../../contract/index.ts';
import { usageHost } from './host.ts';

describe('the jobs the kernel arms', () => {
  test('J-0020 J-0081 J-0090 J-0124 the budgets are measured once a minute, after the last published pauses are restored', async () => {
    const { host, scheduled } = await usageHost();

    const restore = scheduled.find(job => job.id === 'usage-restore');
    const tick = scheduled.find(job => job.id === 'usage-budget');
    expect(restore?.schedule).toEqual({ onceAfterStart: true });
    expect(tick?.schedule).toEqual({ every: milliseconds(60_000) });
    expect(tick?.after).toEqual(['usage-restore']);
    expect(host.jobIds()).toEqual(expect.arrayContaining(['usage-restore', 'usage-budget']));
    await host.stop();
  });

  test('J-0082 a change to usage.yaml measures the budgets now, not at the next minute', async () => {
    const { host } = await usageHost();
    expect((await host.request('GET', '/v1/usage/budgets')).json()).toEqual({ budgets: [] });

    host.setConfig('usage.yaml', { budgets: { work: { daily: { trigger: 5, hard: 9 } } } });
    await host.settle();

    const view = (await host.request('GET', '/v1/usage/budgets')).json<{ budgets: { login: string }[] }>();
    expect(view.budgets.map(entry => entry.login)).toEqual(['work']);
    await host.stop();
  });

  test('J-0010 J-0041 J-0086 insights ingestion is armed with a fifteen-minute backstop; a pass reads the fleet and says the index changed', async () => {
    const { host, scheduled } = await usageHost();

    expect(scheduled.find(job => job.id === 'usage-ingest')?.schedule).toEqual({ every: milliseconds(15 * 60_000) });
    await host.runJob('usage-ingest');

    expect(host.published.filter(entry => entry.event === InsightsChanged.name)).toHaveLength(1);
    await host.stop();
  });

  test('J-0227 an ended turn nudges one ingestion pass thirty seconds on, and the fifteen-minute job stays the backstop', async () => {
    const { host, scheduled, hooks } = await usageHost();
    const changed = () => host.published.filter(entry => entry.event === InsightsChanged.name).length;
    expect(scheduled.find(job => job.id === 'usage-ingest')?.schedule).toEqual({ every: milliseconds(15 * 60_000) });

    hooks['turn.ended']?.({ ferret: 'done', turn: 't1', outcome: 'completed', endedAt: '2026-11-16T09:00:00.000Z' });
    await host.clock.advance(29_999);
    await host.settle();
    expect(changed()).toBe(0);

    await host.clock.advance(1);
    await host.settle();
    expect(changed()).toBe(1);
    await host.stop();
  });

  test('J-0108 J-0138 J-0263 J-0264 a performance profile samples the daemon on the kernel timers and closes at its window', async () => {
    const { host } = await usageHost();

    const started = (await host.request('POST', '/v1/diagnostics/profile', { body: { seconds: 5 } })).json<{
      state: string;
      id: string;
    }>();
    expect(started.state).toBe('running');
    // The first gauge read lands before the window's end is scheduled.
    for (let round = 0; round < 20; round += 1) await Promise.resolve();
    expect(host.clock.pending()).toBeGreaterThan(0);
    await host.clock.advance(5_000);
    type Done = { state: string; report?: { windowMs: number } };
    const read = async () => (await host.request('GET', `/v1/diagnostics/profile/${started.id}`)).json<Done>();
    let done = await read();
    for (let turn = 0; turn < 50 && done.state !== 'finished'; turn += 1) {
      await new Promise(resolve => setTimeout(resolve, 1));
      done = await read();
    }
    expect(done.state).toBe('finished');
    expect(done.report?.windowMs).toBe(5_000);
    await host.stop();
  });

  test('J-0268 one read of GET /v1/usage makes one watch of the provider quotas, at most one provider read a minute', async () => {
    const { host, logins } = await usageHost();
    logins.setLogins([
      sampleLogin('work', {
        store: 'environment',
        environment: {
          preset: { id: 'zai-glm', label: 'Fixture quota', docs: 'https://example.test/quota' },
          variables: [
            { name: 'ANTHROPIC_BASE_URL', kind: 'plain', value: 'https://api.z.ai/api/anthropic' },
            { name: 'ANTHROPIC_AUTH_TOKEN', kind: 'secret', secrets: ['FIXTURE_QUOTA_KEY'], set: true },
          ],
          quotaSource: 'zai-coding-plan',
          missingSecrets: [],
          test: { available: false, reason: 'fixture' },
        },
      }),
    ]);
    logins.answerSpend({
      kind: 'completion',
      payload: { data: { limits: [{ type: 'TOKENS_LIMIT', percentage: 5 }] } },
    });

    await host.request('GET', '/v1/usage');
    await host.request('GET', '/v1/usage');
    expect(logins.spends).toHaveLength(1);

    await host.clock.advance(60_000);
    await host.request('GET', '/v1/usage');
    expect(logins.spends).toHaveLength(2);
    await host.stop();
  });

  test('J-0028 a login that comes or goes shows in the feed at once, not after the cache interval', async () => {
    const { host, logins } = await usageHost();
    const agents = async () =>
      (await host.request('GET', '/v1/usage')).json<{ accounts: { agent: string }[] }>().accounts.map(row => row.agent);
    expect(await agents()).toEqual(['work']);

    logins.setLogins([sampleLogin('work'), sampleLogin('home')]);
    expect(await agents()).toEqual(['work']);

    host.emit(LoginChanged, { loginId: 'home' as LoginView['id'], change: 'added' });
    await host.settle();
    expect((await agents()).sort()).toEqual(['home', 'work']);
    await host.stop();
  });
  test.skip('J-0115 the event-loop lag meter beats every interval and feeds the performance report — pending port: the kernel hands Usage no event-loop reading yet (the profile report says so in its limitations)', () => {});
});
