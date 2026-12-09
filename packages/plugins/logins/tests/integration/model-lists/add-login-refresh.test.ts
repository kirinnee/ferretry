/**
 * K4-2: a login added through Logins (a config write the watcher sees) has its model list read right after, so the very
 * next read of the list (the picker's `POST …/model-list/refresh`) answers the models, not `unavailable`. A keys-only add
 * makes a login with NO preset (a base URL and a key): its list is read from its own address.
 */
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { describe, expect, test } from 'bun:test';
import { testHost } from '@ferretry/kernel/testing';
import type { VaultApi } from '@ferretry/core-vault/contract';
import daemon from '../../../daemon/index.ts';
import { emptyVault } from '../../support/fake-vault.ts';

const LIST = { data: [{ id: 'strict-small' }, { id: 'strict-large' }] };

interface Sent {
  readonly secret: string;
  readonly hosts: readonly string[];
  readonly url: string;
  readonly placement: unknown;
}

function listingVault(sent: Sent[]): VaultApi {
  return {
    ...emptyVault(),
    names: async () => [{ name: 'GATEWAY_KEY' }, { name: 'DEEPSEEK_API_KEY' }],
    has: async () => true,
    authorizeFetch: async (secret: unknown, hosts: readonly string[], request: { url: string }, placement: unknown) => {
      sent.push({ secret: String(secret), hosts, url: request.url, placement });
      return { kind: 'completion', payload: LIST };
    },
  } as unknown as VaultApi;
}

async function afterAdd(logins: Record<string, unknown>) {
  const sent: Sent[] = [];
  const host = await testHost({
    plugins: [daemon],
    fakes: { gate: new FakeGate(), vault: listingVault(sent) },
    config: { logins: {} },
  });
  await host.settle();
  host.setConfig('logins', logins);
  await host.settle();
  return { host, sent };
}

type Answer = { outcome: string; list?: { ids: string[] } };

describe('a login added after boot', () => {
  test('a preset-less key login lists its models from its own address on the very next read (K4 SIT shape)', async () => {
    const { host, sent } = await afterAdd({
      gateway: {
        harness: 'claude-code',
        store: 'environment',
        env: {
          ANTHROPIC_API_KEY: '${secret:GATEWAY_KEY}',
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:8123',
          ANTHROPIC_MODEL: 'claude-haiku-4-5',
        },
      },
    });
    try {
      const read = await host.request('POST', '/v1/logins/gateway/model-list/refresh', { body: {} });
      const answer = read.json<Answer>();
      expect(answer.outcome).not.toBe('unavailable');
      expect(answer.list?.ids).toEqual(['strict-small', 'strict-large']);
      // The key goes to the login's own host and nowhere else, as an x-api-key on GET <base>/v1/models.
      expect(sent).toEqual([
        {
          secret: 'GATEWAY_KEY',
          hosts: ['127.0.0.1:8123'],
          url: 'http://127.0.0.1:8123/v1/models',
          placement: { header: 'x-api-key' },
        },
      ]);
    } finally {
      await host.stop();
    }
  });

  test('a preset-less login with a plain-http address off this machine, or no key, stays unavailable and sends nothing', async () => {
    const { host, sent } = await afterAdd({
      insecure: {
        harness: 'claude-code',
        store: 'environment',
        env: { ANTHROPIC_BASE_URL: 'http://gateway.example.com', ANTHROPIC_AUTH_TOKEN: '${secret:GATEWAY_KEY}' },
      },
      keyless: {
        harness: 'claude-code',
        store: 'environment',
        env: { ANTHROPIC_BASE_URL: 'https://gateway.example.com' },
      },
    });
    try {
      for (const id of ['insecure', 'keyless']) {
        const read = await host.request('POST', `/v1/logins/${id}/model-list/refresh`, { body: {} });
        expect(read.json<Answer>().outcome).toBe('unavailable');
      }
      expect(sent).toEqual([]);
    } finally {
      await host.stop();
    }
  });

  test('a preset login lists its models on the very next read too', async () => {
    const { host } = await afterAdd({
      deepseek: {
        harness: 'claude-code',
        store: 'environment',
        preset: 'deepseek',
        env: {
          ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
          ANTHROPIC_AUTH_TOKEN: '${secret:DEEPSEEK_API_KEY}',
        },
      },
    });
    try {
      const read = await host.request('POST', '/v1/logins/deepseek/model-list/refresh', { body: {} });
      expect(read.json<Answer>().list?.ids).toEqual(['strict-small', 'strict-large']);
    } finally {
      await host.stop();
    }
  });
});
