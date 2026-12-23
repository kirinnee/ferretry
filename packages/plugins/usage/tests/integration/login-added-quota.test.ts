import { describe, expect, test } from 'bun:test';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { LoginChanged } from '@ferretry/plugin-logins/contract';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { LoginIdSchema } from '../../contract/index.ts';
import usage from '../../daemon/index.ts';

/** A key login's quota is read when the login arrives, with nobody looking: no list, no feed, no job is asked here. */

const NEW = LoginIdSchema.parse('new-key');
const key = (id: string) =>
  sampleLogin(id, {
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

async function world() {
  const logins = fakeLogins([key('new-key'), key('other-key')]);
  logins.answerSpend({
    kind: 'completion',
    payload: {
      success: true,
      code: 200,
      data: { limits: [{ type: 'TOKENS_LIMIT', unit: 6, number: 1, percentage: 31 }] },
    },
  });
  const host = await testHost({
    plugins: [usage],
    fakes: { ferrets: new FakeFerrets(), conversation: fakeConversation(), logins, vault: new FakeVault() },
  });
  await host.settle();
  return { host, asked: () => logins.spends.map(call => String(call.loginId)) };
}

describe('the quota of a login that was just added', () => {
  test('is read at once, for that login only, and once for two words about one change', async () => {
    const { host, asked } = await world();
    try {
      expect(asked()).toEqual([]);
      host.emit(LoginChanged, { loginId: NEW, change: 'added' });
      host.emit(LoginChanged, { loginId: NEW, change: 'added' });
      await host.settle();
      expect(asked()).toEqual(['new-key']);
    } finally {
      await host.stop();
    }
  });

  test('is not asked for a change that brings no new key: a status, a sign-out, a removal', async () => {
    const { host, asked } = await world();
    try {
      for (const change of ['status', 'signed-out', 'disabled', 'removed'] as const)
        host.emit(LoginChanged, { loginId: NEW, change });
      await host.settle();
      expect(asked()).toEqual([]);
    } finally {
      await host.stop();
    }
  });
});
