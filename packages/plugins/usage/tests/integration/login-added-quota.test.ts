import { describe, expect, test } from 'bun:test';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { LoginChanged } from '@ferretry/plugin-logins/contract';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { SecretsChanged } from '@ferretry/core-vault/contract';
import { LoginIdSchema, UsagePort } from '../../contract/index.ts';
import usage from '../../daemon/index.ts';

/** A key login's quota is read when the login arrives, with nobody looking: no list, no feed, no job is asked here. */

const NEW = LoginIdSchema.parse('new-key');
const key = (id: string, more: Partial<Parameters<typeof sampleLogin>[1]> = {}) =>
  sampleLogin(id, {
    ...more,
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

const GOOD = {
  kind: 'completion',
  payload: {
    success: true,
    code: 200,
    data: { limits: [{ type: 'TOKENS_LIMIT', unit: 6, number: 1, percentage: 31 }] },
  },
} as const;

async function world(rows = [key('new-key'), key('other-key')]) {
  const logins = fakeLogins(rows);
  logins.answerSpend(GOOD);
  const host = await testHost({
    plugins: [usage],
    fakes: { ferrets: new FakeFerrets(), conversation: fakeConversation(), logins, vault: new FakeVault() },
  });
  await host.settle();
  const asked = () => logins.spends.map(call => String(call.loginId));
  /** The read looks at the saved reading on disk first, so it is waited for, never counted in turns. */
  const until = async (done: () => boolean) => {
    for (let attempt = 0; attempt < 2_000 && !done(); attempt += 1) await Bun.sleep(1);
  };
  return { host, logins, asked, until };
}

describe('the quota of a login that was just added', () => {
  test('is read at once, for that login only, and once for two words about one change', async () => {
    const { host, asked, until } = await world();
    try {
      expect(asked()).toEqual([]);
      host.emit(LoginChanged, { loginId: NEW, change: 'added' });
      host.emit(LoginChanged, { loginId: NEW, change: 'added' });
      await until(() => asked().length > 0);
      await Bun.sleep(50);
      expect(asked()).toEqual(['new-key']);
    } finally {
      await host.stop();
    }
  });

  test('is not asked for a change that brings no new key: an edit, a switch-off, a status, a sign-out, a removal', async () => {
    const { host, asked } = await world();
    try {
      for (const change of ['edited', 'disabled', 'status', 'signed-out', 'removed'] as const)
        host.emit(LoginChanged, { loginId: NEW, change });
      await Bun.sleep(50);
      expect(asked()).toEqual([]);
    } finally {
      await host.stop();
    }
  });

  test('is asked for no login that is switched off when somebody opens the usage view, nor by the steady round', async () => {
    const { host, asked, until } = await world([key('new-key', { disabled: { source: 'login' } }), key('other-key')]);
    try {
      expect((await host.request('GET', '/v1/usage')).status).toBe(200);
      await until(() => asked().length > 0);
      await host.provided(UsagePort).readings({ logins: ['new-key', 'other-key'], busy: ['new-key'] });
      await Bun.sleep(50);

      expect(asked()).not.toContain('new-key');
      expect(asked()).toContain('other-key');
    } finally {
      await host.stop();
    }
  });

  test('is not asked for a login that arrives switched off', async () => {
    const { host, asked } = await world([key('new-key', { disabled: { source: 'login' } })]);
    try {
      host.emit(LoginChanged, { loginId: NEW, change: 'added' });
      await Bun.sleep(50);
      expect(asked()).toEqual([]);
    } finally {
      await host.stop();
    }
  });

  test('a status of another login, as each new number of it is told, asks no maker again with a key it refused; its own does', async () => {
    const { host, logins, asked, until } = await world();
    try {
      logins.answerSpend({ kind: 'status', status: 401 });
      host.emit(LoginChanged, { loginId: NEW, change: 'added' });
      await until(() => asked().length > 0);
      await Bun.sleep(50);
      logins.answerSpend(GOOD);
      const look = async () => {
        expect((await host.request('GET', '/v1/usage')).status).toBe(200);
        await Bun.sleep(50);
        return asked().filter(id => id === 'new-key').length;
      };
      const refused = asked().length;
      for (let number = 0; number < 10; number += 1) {
        host.emit(LoginChanged, { loginId: 'other-key' as typeof NEW, change: 'status' });
        expect(await look()).toBe(refused);
      }

      host.emit(LoginChanged, { loginId: NEW, change: 'status' });
      expect(await look()).toBe(refused + 1);
    } finally {
      await host.stop();
    }
  });

  test('is asked again when a good key arrives for a refused one, and only that login', async () => {
    const { host, logins, asked, until } = await world();
    try {
      logins.answerSpend({ kind: 'status', status: 401 });
      host.emit(LoginChanged, { loginId: NEW, change: 'added' });
      await until(() => asked().length > 0);
      await Bun.sleep(50);
      const refused = asked().length;

      logins.answerSpend(GOOD);
      host.emit(SecretsChanged, { generation: 2 });
      await until(() => asked().length > refused);
      await Bun.sleep(50);
      expect(asked().slice(refused)).toEqual(['new-key']);

      // A secret that changes later, with every reading good, asks nobody.
      host.emit(SecretsChanged, { generation: 3 });
      await Bun.sleep(50);
      expect(asked().length).toBe(refused + 1);
    } finally {
      await host.stop();
    }
  });
});
