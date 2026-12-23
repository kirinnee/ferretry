/** PROBE on the plain base: a price list that loses a model, then gets it back (an ended ferret read through Ferrets' turnUsage). */
import { describe, test } from 'bun:test';
import { FakeFerrets, ferretId, T0 } from '@ferretry/core-ferrets/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import type { ModelPriceCatalog } from '@ferretry/plugin-logins/contract';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import usage from '../../daemon/index.ts';

const PRICED: readonly ModelPriceCatalog[] = [
  {
    id: 'anthropic',
    claude: {
      models: [
        {
          id: 'claude-sonnet-5-5',
          price: {
            provider: 'anthropic',
            input: 3,
            output: 15,
            cacheRead: 0.3,
            cacheWrite5m: 3.75,
            cacheWrite1h: 6,
            source: 'https://prices.example.test/catalog',
            verified: '2026-01-01',
          },
        },
      ],
    },
  },
];
const rows = async (h: Awaited<ReturnType<typeof testHost>>) =>
  JSON.stringify(
    (
      (await h.request('GET', '/v1/usage/insights', { query: { q: 'tokens' } })).json() as {
        results: { id: string; tokens: number | null; equivalentApiCostUsdMicros: number | null; costGap?: string | null }[];
      }
    ).results.map(r => ({ id: r.id, d: r.equivalentApiCostUsdMicros, t: r.tokens, gap: r.costGap ?? null })),
  );

describe('PROBE price loss on the plain base', () => {
  test('price removed then returned', async () => {
    const ferrets = new FakeFerrets();
    const id = ferretId('lead');
    ferrets.add({ id, state: 'stopped', login: 'work' });
    ferrets.setTurnUsage(id, [{ turn: 1, at: T0, model: 'claude-sonnet-5-5', inputTokens: 1200, outputTokens: 300 }]);
    const logins = fakeLogins([sampleLogin('work')]);
    logins.setModelPrices(PRICED);
    const clock = fixedClock(T0);
    const h = await testHost({
      plugins: [usage],
      clock,
      fakes: { ferrets, conversation: fakeConversation(), logins, vault: new FakeVault() },
    });
    await h.runJob('usage-ingest');
    const a = await rows(h);
    logins.setModelPrices([]);
    await clock.advance(60_000);
    await h.runJob('usage-ingest');
    const b = await rows(h);
    logins.setModelPrices(PRICED);
    await clock.advance(60_000);
    await h.runJob('usage-ingest');
    const c = await rows(h);
    console.log(`PROBE price loss: before ${a}`);
    console.log(`PROBE price loss: removed ${b}`);
    console.log(`PROBE price loss: returned ${c}`);
    await h.stop();
  });
});
