import { afterEach, expect, test } from 'bun:test';
import type { LoginsApi, LoginView } from '@ferretry/plugin-logins/contract';
import { sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { LoginIdSchema, type UsageFeedView, UsagePort } from '../../contract/index.ts';
import { usageAt } from '../support/usage-host.ts';

let stop: (() => Promise<void>) | undefined;
afterEach(async () => await stop?.());

const zai = {
  store: 'environment',
  environment: {
    preset: { id: 'zai-glm', label: 'Fixture', docs: 'https://example.test/quota' },
    variables: [
      { name: 'ANTHROPIC_BASE_URL', kind: 'plain', value: 'https://api.z.ai/api/anthropic' },
      { name: 'ANTHROPIC_AUTH_TOKEN', kind: 'secret', secrets: ['FIXTURE_KEY'], set: true },
    ],
    quotaSource: 'zai-coding-plan',
    missingSecrets: [],
    test: { available: false, reason: 'fixture' },
  },
} as unknown as Partial<LoginView>;
const window = (usedPercent: number): Partial<LoginView> => ({ usage: { fiveHour: { usedPercent }, weekly: {} } });

async function machine() {
  const made = await usageAt();
  stop = async () => await made.host.stop();
  const row = async () => (await made.host.request('GET', '/v1/usage')).json<UsageFeedView>().accounts[0];
  return { ...made, api: made.host.provided(UsagePort), row };
}

test('a login that became a harness sign-in shows its own usage, not the provider quota it had before', async () => {
  const { host, logins, api, row } = await machine();
  logins.setLogins([sampleLogin('work', zai)]);
  logins.answerSpend({
    kind: 'completion',
    payload: { data: { limits: [{ type: 'TOKENS_LIMIT', percentage: 100 }] } },
  });
  expect(await row()).toMatchObject({ fiveHourPercent: 100, atLimit: true });

  logins.setLogins([sampleLogin('work', window(3))]);
  await host.clock.advance(5 * 60_000);

  expect(await row()).toMatchObject({ fiveHourPercent: 3, atLimit: false });
  expect(await api.headroomPercent('work')).toBe(97);
});

test('a login that cannot be asked about is answered as it was last known, and fails no other', async () => {
  const { logins, api } = await machine();
  logins.setLogins([sampleLogin('work', window(3)), sampleLogin('home', window(9))]);
  const both = { logins: ['work', 'home'], busy: [] };
  const before = await api.readings(both);
  const get: LoginsApi['get'] = logins.get.bind(logins);
  logins.get = async id => {
    if (id === LoginIdSchema.parse('home')) throw new Error('the store is unreadable');
    return await get(id);
  };
  expect(await api.readings(both)).toEqual(before);
  expect(before.map(reading => reading.reading?.fiveHour.usedPercent)).toEqual([3, 9]);
});

test('the steady job asks Logins nothing while no login is due', async () => {
  const { host, logins, api } = await machine();
  logins.setLogins([sampleLogin('work', window(3))]);
  let listed = 0;
  const list = logins.list.bind(logins);
  logins.list = async () => {
    listed += 1;
    return await list();
  };
  await api.readings({ logins: ['work'], busy: [] });
  await host.settle();
  listed = 0;
  for (let tick = 0; tick < 20; tick += 1) {
    await host.clock.advance(15_000);
    await host.runJob('usage-steady-reads');
    await host.settle();
  }
  expect(listed).toBe(0);
  await host.clock.advance(60 * 60_000);
  await host.runJob('usage-steady-reads');
  await host.settle();
  expect(listed).toBeGreaterThan(0);
});

test('an environment login’s reading is the provider’s, fresh only when its endpoint answered', async () => {
  const { host, logins, api } = await machine();
  logins.setLogins([sampleLogin('work', zai)]);
  logins.answerSpend({ kind: 'completion', payload: { data: { limits: [{ type: 'TOKENS_LIMIT', percentage: 64 }] } } });
  const asked = { logins: ['work'], busy: ['work'] };
  const read = async () => {
    await api.readings(asked);
    // The read runs behind the answer, as the steady job's does.
    for (let step = 0; step < 80; step += 1) await Promise.resolve();
    return (await api.readings(asked))[0];
  };
  expect(await read()).toMatchObject({
    source: 'provider',
    freshAt: host.clock.now(),
    reading: { fiveHour: { usedPercent: 64 }, provider: { via: 'endpoint' } },
  });
});

test('an answer too large or unreadable is said so, and is no reading', async () => {
  for (const kind of ['oversized', 'unreadable'] as const) {
    const { logins, api, row } = await machine();
    logins.setLogins([sampleLogin('work', zai)]);
    logins.answerSpend({ kind });
    await row();
    const quota = await api.quota(LoginIdSchema.parse('work'));
    expect(quota?.via).toBe('unknown');
    expect(quota?.note).toBe('The provider answered its quota endpoint with something Ferretry cannot read.');
    await stop?.();
  }
});
