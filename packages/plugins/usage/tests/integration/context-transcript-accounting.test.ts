import { describe, expect, test } from 'bun:test';
import type { FerretId, HarnessTranscriptBytes } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeMailbox } from '@ferretry/core-mailbox/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import conversation from '@ferretry/plugin-conversation/daemon';
import { ConversationPort } from '@ferretry/plugin-conversation/contract';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import type { ModelPriceCatalog } from '@ferretry/plugin-logins/contract';
import { type ContextAnalysis, UsagePort } from '../../contract/index.ts';
import usage from '../../daemon/index.ts';

// Invented records with the keys observed in local rollouts. No real text, paths or identifiers are fixtures.
// Prices are deliberately invented too: they make every token category independently checkable.
const stamp = (n: number) => new Date(Date.UTC(2026, 11, 20, 9) + n * 1_000).toISOString();
const record = (n: number, type: string, payload: object) => ({ timestamp: stamp(n), ordinal: n, type, payload });
const tokens = (n: number, cached: number, total: number) =>
  record(n, 'event_msg', {
    type: 'token_count',
    info: {
      total_token_usage: {
        input_tokens: total - 20,
        cached_input_tokens: cached,
        output_tokens: 20,
        total_tokens: total,
      },
      last_token_usage: {
        input_tokens: 1_000,
        cached_input_tokens: cached,
        cache_write_input_tokens: 0,
        output_tokens: 20,
        reasoning_output_tokens: 5,
        total_tokens: 1_020,
      },
      model_context_window: 200_000,
    },
    rate_limits: null,
  });
const CODEX = [
  record(0, 'session_meta', { id: 'invented-rollout', model_provider: 'openai' }),
  record(1, 'turn_context', { model: 'gpt-6.2-sol', effort: 'high' }),
  record(2, 'event_msg', { type: 'task_started', turn_id: 'turn-one' }),
  tokens(3, 900, 1_020),
  tokens(4, 900, 1_020), // The harness restates an unchanged total: no new request.
  record(5, 'event_msg', { type: 'task_complete', turn_id: 'turn-one' }),
  record(6, 'event_msg', {
    type: 'thread_settings_applied',
    thread_settings: { model: 'gpt-6.3-astra', reasoning_effort: 'high' },
  }),
  record(7, 'event_msg', { type: 'task_started', turn_id: 'turn-two' }),
  tokens(8, 100, 2_040),
  record(9, 'event_msg', { type: 'task_complete', turn_id: 'turn-two' }),
];
const PRICE = {
  provider: 'openai',
  input: 1,
  output: 8,
  cacheRead: 0.1,
  reasoning: 8,
  source: 'https://prices.example.test/catalog',
  verified: '2026-01-01',
} as const;
const CATALOGS: readonly ModelPriceCatalog[] = [
  {
    id: 'openai',
    codex: {
      models: [
        { id: 'gpt-6.2-sol', price: PRICE },
        { id: 'gpt-6.3-astra', price: PRICE },
      ],
    },
  },
];

async function boot(records: readonly object[], format = 'codex') {
  const id = ferretId('accounting-fixture');
  const bytes = new TextEncoder().encode(`${records.map(r => JSON.stringify(r)).join('\n')}\n`);
  const handle = (): HarnessTranscriptBytes => ({
    format,
    file: 'invented-file',
    size: bytes.length,
    mtimeMs: 1,
    read: async (offset, length) => bytes.slice(offset, offset + length),
    stat: async () => ({ size: bytes.length, mtimeMs: 1 }),
    close: async () => undefined,
  });
  const fake = new FakeFerrets();
  fake.add({ id, harness: format === 'codex' ? 'codex' : 'claude-code', state: 'stopped', login: 'work' });
  const ferrets = Object.assign(fake, {
    harness: async (_id: FerretId) => ({ transcriptBytes: async () => handle() }) as never,
  });
  const logins = fakeLogins([sampleLogin('work')]);
  logins.setModelPrices(CATALOGS);
  const h = await testHost({
    plugins: [conversation, usage],
    clock: fixedClock(stamp(100)),
    fakes: { ferrets, logins, vault: new FakeVault(), asks: new StubAsksV2(), mailbox: new FakeMailbox() },
  });
  return { h, id };
}

describe('real transcript records through Conversation and both Usage views', () => {
  test('Codex settings price calls once and a model switch uses Codex cache-read semantics despite zero writes', async () => {
    const { h, id } = await boot(CODEX);
    try {
      const projected = await h.provided(ConversationPort).events(id);
      expect(projected.ok).toBe(true);
      if (!projected.ok) throw new Error(projected.error.message);
      expect(projected.value.events.find(e => e.kind === 'settings')).toMatchObject({
        harness: 'codex',
        model: 'gpt-6.2-sol',
      });
      expect(projected.value.events.find(e => e.kind === 'usage')).toMatchObject({
        harness: 'codex',
        input: 100,
        cacheRead: 900,
        cacheWrite: 0,
      });
      const response = await h.request('GET', `/v1/ferrets/${id}/context`, { query: { scope: 'self' } });
      expect(response.status).toBe(200);
      const view = response.json<ContextAnalysis>();
      expect(view.kpis).toMatchObject({
        calls: 2,
        tokensIn: 2_000,
        tokensOut: 40,
        cost: { usdMicros: 1_420, unpricedCalls: 0 },
      });
      expect(view.turns.map(t => t.model)).toEqual(expect.arrayContaining(['gpt-6.2-sol', 'gpt-6.3-astra']));
      expect(view.turns.find(t => t.model === 'gpt-6.3-astra')?.miss?.reason).toBe('model-switch');
      const api = h.provided(UsagePort);
      let spend = (await api.sessionSpend([id])).get(id);
      for (let n = 0; n < 200 && spend?.status !== 'read'; n += 1) {
        await new Promise<void>(resolve => setImmediate(resolve));
        spend = (await api.sessionSpend([id])).get(id);
      }
      expect(spend).toMatchObject({
        status: 'read',
        calls: 2,
        inputTokens: 2_000,
        cachedInputTokens: 1_000,
        outputTokens: 40,
        cost: view.kpis.cost,
      });
    } finally {
      await h.stop();
    }
  });
});
