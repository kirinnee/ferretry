import { expect, test } from 'bun:test';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeLogins } from '@ferretry/plugin-logins/contract/testing';
import { UsagePort } from '../../contract/index.ts';
import usage from '../../daemon/index.ts';

test('a normal owner device updates the live zone without configure; other callers and extra fields cannot', async () => {
  const h = await testHost({
    plugins: [usage],
    clock: fixedClock('2026-12-18T05:15:00Z'),
    fakes: { ferrets: new FakeFerrets(), conversation: fakeConversation(), logins: fakeLogins() },
    config: {
      'usage.yaml': {
        timeZone: 'UTC',
        publicFeed: false,
        budgets: { work: { daily: { hard: 12 }, weekly: { hard: 60 } } },
      },
    },
  });
  try {
    await h.runJob('usage-budget');
    const before = (await h.provided(UsagePort).budgets()).budgets[0]!.budget;
    expect(before.timeZone).toBe('UTC');
    expect(before.daily).toMatchObject({ startsAt: '2026-12-18T00:00:00.000Z', resetsAt: '2026-12-19T00:00:00.000Z' });
    expect(before.weekly).toMatchObject({ startsAt: '2026-12-14T00:00:00.000Z', resetsAt: '2026-12-21T00:00:00.000Z' });
    const body = { timeZone: 'America/Los_Angeles' };
    const device = { kind: 'device', holder: 'dev_owner', capabilities: ['fleet.use'] } as const;
    const denied = await h.request('POST', '/v1/usage/time-zone', { body, as: { ...device, capabilities: [] } });
    expect(denied.status).toBe(403);
    const moved = await h.request('POST', '/v1/usage/time-zone', { body, as: device });
    expect(moved.status).toBe(200);
    expect(h.provided(UsagePort).reminderTimeZone()).toBe(body.timeZone);
    await h.runJob('usage-budget');
    expect((await h.provided(UsagePort).budgets()).budgets[0]!.budget).toEqual(before);
    expect((await h.request('POST', '/v1/usage/time-zone', { body })).status).toBe(403);
    expect(
      (await h.request('POST', '/v1/usage/time-zone', { body, as: { kind: 'ferret', id: 'agent-one' } })).status,
    ).toBe(403);
    const unrelated = await h.request('POST', '/v1/usage/time-zone', {
      body: { timeZone: 'UTC', publicFeed: true },
      as: device,
    });
    expect(unrelated.status).toBe(400);
    expect(h.provided(UsagePort).reminderTimeZone()).toBe(body.timeZone);
  } finally {
    await h.stop();
  }
});
