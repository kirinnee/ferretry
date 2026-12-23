import { describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeMailbox } from '@ferretry/core-mailbox/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import conversation from '@ferretry/plugin-conversation/daemon';
import type { ModelPriceCatalog } from '@ferretry/plugin-logins/contract';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { instantFromEpochMs } from '@ferretry/std';
import usage from '../../../daemon/index.ts';

/**
 * The dollars of a finished ferret's Insights row are made with the price list the row is signed with, also when its fold is still held
 * in memory from before a price edit. Over the real Usage plugin and the real Conversation reader.
 */

const AT = Date.UTC(2026, 11, 20, 9);

const prices = (times: number, model = 'claude-sonnet-5-5'): readonly ModelPriceCatalog[] => [
  {
    id: 'anthropic',
    claude: {
      models: [
        {
          id: model,
          price: {
            provider: 'anthropic',
            input: 3 * times,
            output: 15 * times,
            cacheRead: 0.3 * times,
            cacheWrite5m: 3.75 * times,
            cacheWrite1h: 6 * times,
            source: 'https://prices.example.test/catalog',
            verified: '2026-01-01',
          },
        },
      ],
    },
  },
];

const line = (record: object): string => `${JSON.stringify(record)}\n`;
/** One prompt and one request: 1,000,000 tokens in and nothing else, so $3 at the first list. */
const TRANSCRIPT = new TextEncoder().encode(
  line({
    type: 'user',
    uuid: 'u1',
    sessionId: 's',
    timestamp: instantFromEpochMs(AT),
    message: { role: 'user', content: 'Invented prompt.' },
  }) +
    line({
      type: 'assistant',
      uuid: 'a1',
      sessionId: 's',
      timestamp: instantFromEpochMs(AT + 1_000),
      message: {
        id: 'request-1',
        model: 'claude-sonnet-5-5',
        role: 'assistant',
        type: 'message',
        content: [{ type: 'text', text: 'Invented reply.' }],
        usage: {
          input_tokens: 1_000_000,
          output_tokens: 0,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      },
    }),
);

const world = async (catalog: readonly ModelPriceCatalog[]) => {
  const fake = new FakeFerrets();
  const id = ferretId('finished');
  fake.add({
    id,
    harness: 'claude-code',
    state: 'stopped',
    login: 'work',
    createdAt: instantFromEpochMs(AT),
    stateAt: instantFromEpochMs(AT + 60_000),
  } as never);
  const ferrets = Object.assign(fake, {
    harness: async (_ferret: FerretId) =>
      ({
        transcriptBytes: async () => ({
          format: 'claude',
          file: 'invented-file',
          size: TRANSCRIPT.length,
          mtimeMs: 1,
          ownerCreatedAt: instantFromEpochMs(AT),
          read: async (offset: number, length: number) => TRANSCRIPT.slice(offset, offset + length),
          stat: async () => ({ size: TRANSCRIPT.length, mtimeMs: 1 }),
          close: async () => undefined,
        }),
      }) as never,
  });
  const logins = fakeLogins([sampleLogin('work')]);
  logins.setModelPrices(catalog);
  const h = await testHost({
    plugins: [conversation, usage],
    fakes: { ferrets, logins, vault: new FakeVault(), asks: new StubAsksV2(), mailbox: new FakeMailbox() },
  });
  const row = async () => {
    await h.runJob('usage-ingest');
    const answer = await h.request('GET', '/v1/usage/insights', { query: { q: '{}', session: id } });
    return answer.json<{
      results: { tokens: number | null; equivalentApiCostUsdMicros: number | null; countedOldWay?: boolean }[];
    }>().results[0];
  };
  return { h, logins, row };
};

describe('a price edit after a ferret ended', () => {
  test('prices its row anew, though its fold is still held in memory with the old prices', async () => {
    const { h, logins, row } = await world(prices(1));
    try {
      expect((await row())?.equivalentApiCostUsdMicros).toBe(3_000_000);
      logins.setModelPrices(prices(2));
      expect((await row())?.equivalentApiCostUsdMicros).toBe(6_000_000);
      // And back again: the row always holds the dollars of the list in force.
      logins.setModelPrices(prices(1));
      expect((await row())?.equivalentApiCostUsdMicros).toBe(3_000_000);
    } finally {
      await h.stop();
    }
  });

  test('gives a price to a model that had none when the ferret ended', async () => {
    const { h, logins, row } = await world(prices(1, 'another-model'));
    try {
      expect(await row()).toMatchObject({ tokens: 1_000_000, equivalentApiCostUsdMicros: null });
      logins.setModelPrices(prices(1));
      expect(await row()).toMatchObject({ tokens: 1_000_000, equivalentApiCostUsdMicros: 3_000_000 });
    } finally {
      await h.stop();
    }
  });
});
