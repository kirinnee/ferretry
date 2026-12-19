/**
 * The signed model feed reaches every login's picker, keyless: a login with no way to list models (a sign-in) gets the feed's
 * ids for its provider as a list that is never complete, so they read as "New, not reviewed" rows. A keyed list the login holds
 * wins, and a build without the Feed plugin answers as it always did.
 */
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import type { VaultApi } from '@ferretry/core-vault/contract';
import { describe, expect, test } from 'bun:test';
import { FeedPort, type FeedApi } from '@ferretry/plugin-feed/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import daemon from '../../../daemon/index.ts';
import { emptyVault } from '../../support/fake-vault.ts';

const READ_AT = '2026-12-11T10:00:00.000Z';

function feedPort(models: Record<string, readonly string[]>, readAt: string | null = READ_AT): FeedApi {
  return {
    models: async (provider: string) => models[provider] ?? [],
    pin: async () => undefined,
    status: async () => ({
      state: 'fresh',
      modelCount: 0,
      ...(readAt === null ? {} : { readAt }),
      sentence: 'model feed',
    }),
  } as unknown as FeedApi;
}

/** A stand-in for the Feed plugin: it provides the feed port and nothing else. */
const feedStandIn = (api: FeedApi) =>
  implementDaemon(
    definePlugin({
      id: 'feed',
      title: 'Feed',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      provides: { feed: FeedPort },
    }),
    { build: () => ({ provides: { feed: api } }) },
  );

async function host(feed: FeedApi | undefined, vault: VaultApi = emptyVault()) {
  const booted = await testHost({
    plugins: feed === undefined ? [daemon] : [daemon, feedStandIn(feed)],
    fakes: { gate: new FakeGate(), vault },
    config: {
      logins: {
        claude: { harness: 'claude-code', store: 'host' },
        zai: {
          harness: 'claude-code',
          store: 'environment',
          preset: 'zai-glm',
          env: { ANTHROPIC_AUTH_TOKEN: '${secret:ZAI_KEY}' },
        },
      },
    },
  });
  await booted.settle();
  return booted;
}

type Answer = { outcome: string; list?: { ids: string[]; complete: boolean; fetchedAt: string } };
const ask = async (h: Awaited<ReturnType<typeof host>>, id: string) =>
  (await h.request('POST', `/v1/logins/${id}/model-list/refresh`, { body: {} })).json<Answer>();

describe('the feed in a login picker', () => {
  test('a sign-in login with no list of its own gets the feed ids for its provider, never complete', async () => {
    const h = await host(feedPort({ anthropic: ['claude-fable-5-2', 'claude-opus-5-5'], openai: ['gpt-6.2-sol'] }));
    try {
      const answer = await ask(h, 'claude');
      expect(answer.outcome).toBe('current');
      expect(answer.list).toEqual({
        fetchedAt: READ_AT,
        complete: false,
        ids: ['claude-fable-5-2', 'claude-opus-5-5'],
      });
    } finally {
      await h.stop();
    }
  });

  test('an id the list grammar refuses is left out, and a provider the feed does not name adds nothing', async () => {
    const h = await host(feedPort({ anthropic: ['claude-ok', 'claude[1m]'] }));
    try {
      expect((await ask(h, 'claude')).list?.ids).toEqual(['claude-ok']);
      // `zai-glm` reads the zai catalog; the feed names none, so the answer is what it was: no list.
      expect((await ask(h, 'zai')).list).toBeUndefined();
    } finally {
      await h.stop();
    }
  });

  test('a feed that holds nothing yet, or has no read time, changes nothing', async () => {
    const empty = await host(feedPort({}));
    const unread = await host(feedPort({ anthropic: ['claude-x'] }, null));
    try {
      expect((await ask(empty, 'claude')).outcome).toBe('unavailable');
      expect((await ask(unread, 'claude')).outcome).toBe('unavailable');
    } finally {
      await empty.stop();
      await unread.stop();
    }
  });

  test('a build without the Feed plugin answers as before', async () => {
    const h = await host(undefined);
    try {
      expect(await ask(h, 'claude')).toMatchObject({ outcome: 'unavailable' });
    } finally {
      await h.stop();
    }
  });
});
