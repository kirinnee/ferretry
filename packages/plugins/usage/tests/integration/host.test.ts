import { describe, expect, test } from 'bun:test';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import usage from '../../daemon/index.ts';

const READ_AT = '2026-10-13T08:00:00.000Z';

async function host(logins = [sampleLogin('work')]) {
  return await testHost({
    plugins: [usage],
    fakes: {
      ferrets: new FakeFerrets(),
      conversation: fakeConversation(),
      logins: fakeLogins(logins),
      vault: new FakeVault(),
    },
  });
}

describe('the usage daemon half on the test host', () => {
  test('it builds and answers the budget standing with no budget set', async () => {
    const h = await host();
    const answer = await h.request('GET', '/v1/usage/budgets');
    expect(answer.status).toBe(200);
    expect(answer.json()).toMatchObject({ budgets: [], limits: {}, etag: expect.any(String) });
    await h.stop();
  });

  test('the public feed is not served while the machine has not opted in', async () => {
    const h = await host();
    expect((await h.request('GET', '/usage')).status).toBe(404);
    expect((await h.request('GET', '/metrics')).status).toBe(404);
    await h.stop();
  });

  test('a signed-in reader gets the feed with one row per login', async () => {
    const h = await host();
    const answer = await h.request('GET', '/v1/usage');
    expect(answer.status).toBe(200);
    expect(answer.json<{ accounts: { agent: string }[] }>().accounts.map(row => row.agent)).toEqual(['work']);
    await h.stop();
  });

  // THE DOOR ITSELF: a login's own reading time says when the person's account was last looked at, so it rides only on the
  // signed-in view. The credential-less body is the one line (`publicUsageRows` in the daemon's snapshot) that keeps it off.
  test('the feed served without a credential never carries when a login was read; the signed-in one does', async () => {
    const h = await host([
      sampleLogin('work', { usage: { fiveHour: { usedPercent: 12 }, weekly: {}, at: READ_AT as never } }),
    ]);
    h.setConfig('usage.yaml', { publicFeed: true });
    await h.settle();

    const open = await h.request('GET', '/usage');
    expect(open.status).toBe(200);
    expect(open.json<{ accounts: { agent: string }[] }>().accounts.map(row => row.agent)).toEqual(['work']);
    expect(open.body).not.toContain('readAt');
    expect(open.body).not.toContain(READ_AT);
    expect((await h.request('GET', '/metrics')).body).not.toContain(READ_AT);

    const signedIn = await h.request('GET', '/v1/usage');
    expect(signedIn.json<{ accounts: { readAt?: string }[] }>().accounts[0]?.readAt).toBe(READ_AT);
    await h.stop();
  });

  test('a number Logins has read anew is in the feed two seconds later, and a limit ends when its window refills', async () => {
    const logins = fakeLogins([]);
    const h = await testHost({
      plugins: [usage],
      fakes: { ferrets: new FakeFerrets(), conversation: fakeConversation(), logins, vault: new FakeVault() },
    });
    h.setConfig('usage.yaml', { publicFeed: true });
    await h.settle();
    const refills = h.clock.nowMs() + 60_000;
    const read = (usedPercent: number) =>
      logins.setLogins([
        sampleLogin('work', {
          usage: {
            fiveHour: { usedPercent, resetsAt: instantFromEpochMs(refills) },
            weekly: { usedPercent: 40 },
            at: instantFromEpochMs(h.clock.nowMs()),
          },
        }),
      ]);
    const row = async (door: '/v1/usage' | '/usage') =>
      (await h.request('GET', door)).json<{ accounts: { fiveHourPercent?: number; atLimit?: boolean }[] }>()
        .accounts[0];

    read(12);
    expect(await row('/v1/usage')).toMatchObject({ fiveHourPercent: 12, atLimit: false });
    read(100);
    await h.clock.advance(2_000);
    expect(await row('/v1/usage')).toMatchObject({ fiveHourPercent: 100, atLimit: true });
    expect(await row('/usage')).toMatchObject({ fiveHourPercent: 100, atLimit: true });

    // Nobody reads the login again: its window turns over by itself.
    await h.clock.advance(60_000);
    expect(await row('/v1/usage')).toMatchObject({ atLimit: false });
    const open = await row('/usage');
    expect(open).toMatchObject({ weeklyPercent: 40, atLimit: false });
    expect(open).not.toHaveProperty('fiveHourPercent');
    await h.stop();
  });
});
