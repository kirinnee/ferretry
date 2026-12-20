import { describe, expect, test } from 'bun:test';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { LoginIdSchema, UsagePort } from '../../contract/index.ts';
import usage from '../../daemon/index.ts';

async function settle() {
  for (let step = 0; step < 80; step++) await Promise.resolve();
}

const OLD = instantFromEpochMs(Date.parse('2026-11-01T00:00:00.000Z'));
const native = sampleLogin('native', {
  usage: { fiveHour: { usedPercent: 20 }, weekly: { usedPercent: 30 }, source: 'codex-rollout', at: OLD },
});
const environment = sampleLogin('provider', {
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
});

async function fixture() {
  const logins = fakeLogins([native, environment]);
  logins.answerSpend({
    kind: 'completion',
    payload: {
      success: true,
      code: 200,
      data: { limits: [{ type: 'TOKENS_LIMIT', unit: 6, number: 1, percentage: 96 }] },
    },
  });
  const host = await testHost({
    plugins: [usage],
    fakes: { ferrets: new FakeFerrets(), conversation: fakeConversation(), logins, vault: new FakeVault() },
  });
  const api = host.provided(UsagePort);
  const readings: typeof api.readings = async request => {
    await api.readings(request);
    await settle();
    return await api.readings(request);
  };
  return { host, logins, api: { ...api, readings } };
}

describe('Usage owns steady readings through its daemon port and kernel job', () => {
  test('distinguishes endpoint freshness from cached-native timestamps and unknown logins', async () => {
    const { host, api, logins } = await fixture();
    try {
      const rows = await api.readings({ logins: ['native', 'provider', 'missing'], busy: ['provider'] });
      expect(rows[0]).toEqual({ login: native.id, reading: native.usage, source: 'cached-native' });
      expect(rows[1]?.source).toBe('provider');
      expect(rows[1]?.reading?.provider?.note).toBeUndefined();
      expect(rows[1]?.freshAt).toBe(host.clock.now());
      expect(rows[1]?.reading?.fiveHour.usedPercent).toBe(96);
      expect(rows[1]?.reading?.weekly.usedPercent).toBeUndefined();
      expect(rows[2]).toEqual({ login: LoginIdSchema.parse('missing'), source: 'cached-native' });
      expect(logins.spends.map(call => call.loginId)).toEqual(['provider']);
    } finally {
      await host.stop();
    }
  });

  test('the scheduled job refreshes busy providers at 15 seconds and keeps native source times', async () => {
    const { host, api, logins } = await fixture();
    try {
      const request = { logins: ['native', 'provider'], busy: ['native', 'provider'] };
      await api.readings(request);
      await host.clock.advance(13_999);
      await host.runJob('usage-steady-reads');
      await settle();
      expect(logins.spends).toHaveLength(1);
      await host.clock.advance(1_001);
      await host.runJob('usage-steady-reads');
      await settle();
      const rows = await api.readings(request);
      expect(logins.spends).toHaveLength(2);
      expect(rows[0]?.freshAt).toBeUndefined();
      expect(rows[0]?.reading?.at).toBe(OLD);
      expect(rows[1]?.freshAt).toBe(host.clock.now());
    } finally {
      await host.stop();
    }
  });

  test('idle provider readings wait an hour', async () => {
    const { host, api, logins } = await fixture();
    try {
      await api.readings({ logins: ['provider'], busy: [] });
      await host.clock.advance(3_598_999);
      await host.runJob('usage-steady-reads');
      await settle();
      expect(logins.spends).toHaveLength(1);
      await host.clock.advance(1_001);
      await host.runJob('usage-steady-reads');
      await settle();
      expect(logins.spends).toHaveLength(2);
    } finally {
      await host.stop();
    }
  });

  test('a provider blip preserves the original measurement timestamp', async () => {
    const { host, api, logins } = await fixture();
    try {
      const request = { logins: ['provider'], busy: ['provider'] };
      const before = await api.readings(request);
      logins.answerSpend({ kind: 'unreachable' });
      await host.clock.advance(15_000);
      await host.runJob('usage-steady-reads');
      await settle();
      const after = await api.readings(request);
      expect(after[0]?.freshAt).toBe(before[0]?.freshAt);
      expect(after[0]?.reading).toEqual(before[0]?.reading);
      expect(logins.spends).toHaveLength(2);
      await host.clock.advance(15_000);
      await host.runJob('usage-steady-reads');
      await settle();
      expect(logins.spends).toHaveLength(2);
      await host.clock.advance(15_000);
      await host.runJob('usage-steady-reads');
      await settle();
      expect(logins.spends).toHaveLength(3);
      logins.answerSpend({
        kind: 'completion',
        payload: {
          success: true,
          code: 200,
          data: { limits: [{ type: 'TOKENS_LIMIT', unit: 6, number: 1, percentage: 50 }] },
        },
      });
      await host.clock.advance(60_000);
      await host.runJob('usage-steady-reads');
      await settle();
      expect(logins.spends).toHaveLength(4);
      await host.clock.advance(15_000);
      await host.runJob('usage-steady-reads');
      await settle();
      expect(logins.spends).toHaveLength(5);
    } finally {
      await host.stop();
    }
  });

  test('a changed target set stops the previous background reads', async () => {
    const { host, api, logins } = await fixture();
    try {
      await api.readings({ logins: ['provider'], busy: ['provider'] });
      await api.readings({ logins: [], busy: ['provider'] });
      await host.clock.advance(30_000);
      await host.runJob('usage-steady-reads');
      await settle();
      expect(logins.spends).toHaveLength(1);
      await api.readings({ logins: ['provider', 'provider'], busy: ['provider'] });
      expect(logins.spends).toHaveLength(2);
    } finally {
      await host.stop();
    }
  });
});

test('daemon restart restores quotas readAt before either steady or watched reads', async () => {
  const { host, api, logins } = await fixture();
  let current = host;
  try {
    const request = { logins: ['provider'], busy: ['provider'] };
    const before = await api.readings(request);
    expect(logins.spends).toHaveLength(1);
    current = await host.restart();
    const restarted = current.provided(UsagePort);
    await restarted.readings(request);
    await settle();
    expect(logins.spends).toHaveLength(1);
    expect((await restarted.readings(request))[0]?.freshAt).toBe(before[0]?.freshAt);
    await current.clock.advance(13_999);
    await current.runJob('usage-steady-reads');
    await settle();
    expect(logins.spends).toHaveLength(1);
    await current.clock.advance(1_001);
    await current.runJob('usage-steady-reads');
    await settle();
    expect(logins.spends).toHaveLength(2);
  } finally {
    await current.stop();
  }
});
