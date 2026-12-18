import { expect, test } from 'bun:test';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeLogins } from '@ferretry/plugin-logins/contract/testing';
import { UsagePort } from '../../contract/index.ts';
import usage from '../../daemon/index.ts';

test('a normal owner device updates the live zone without configure; other callers and extra fields cannot', async () => {
  const h = await testHost({
    plugins: [usage],
    fakes: { ferrets: new FakeFerrets(), conversation: fakeConversation(), logins: fakeLogins() },
    config: { 'usage.yaml': { timeZone: 'UTC', publicFeed: false, budgets: { work: { daily: { hard: 12 } } } } },
  });
  try {
    const body = { timeZone: 'America/Los_Angeles' };
    const device = { kind: 'device', holder: 'dev_owner', capabilities: ['fleet.use'] } as const;
    const denied = await h.request('POST', '/v1/usage/time-zone', { body, as: { ...device, capabilities: [] } });
    expect(denied.status).toBe(403);
    const moved = await h.request('POST', '/v1/usage/time-zone', { body, as: device });
    expect(moved.status).toBe(200);
    expect(h.provided(UsagePort).timeZone()).toBe(body.timeZone);
    expect((await h.request('POST', '/v1/usage/time-zone', { body })).status).toBe(403);
    expect(
      (await h.request('POST', '/v1/usage/time-zone', { body, as: { kind: 'ferret', id: 'agent-one' } })).status,
    ).toBe(403);
    const unrelated = await h.request('POST', '/v1/usage/time-zone', {
      body: { timeZone: 'UTC', publicFeed: true },
      as: device,
    });
    expect(unrelated.status).toBe(400);
    expect(h.provided(UsagePort).timeZone()).toBe(body.timeZone);
  } finally {
    await h.stop();
  }
});
