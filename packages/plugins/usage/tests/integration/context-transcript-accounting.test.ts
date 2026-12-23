import { describe, expect, test } from 'bun:test';
import { appendFile, mkdtemp, open, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Instant, instantFromEpochMs } from '@ferretry/std';
import type { FerretId, AccountingTranscriptBytes as HarnessTranscriptBytes } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeMailbox } from '@ferretry/core-mailbox/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import conversation from '@ferretry/plugin-conversation/daemon';
import { ConversationPort } from '@ferretry/plugin-conversation/contract';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import type { ModelPriceCatalog } from '@ferretry/plugin-logins/contract';
import { CommandCostSchema, type ContextAnalysis, UsagePort } from '../../contract/index.ts';
import usage from '../../daemon/index.ts';
import { MemoryFoldCache } from '../../daemon/lib/context/fold-cache.ts';
import { FoldReads } from '../../daemon/lib/context/fold-reads.ts';
import { CATALOG } from '../support/context-fixtures.ts';

// Invented records with the keys observed in local rollouts. No real text, paths or identifiers are fixtures.
// Prices are deliberately invented too: they make every token category independently checkable.
const stamp = (n: number) => instantFromEpochMs(Date.UTC(2026, 11, 20, 9) + n * 1_000);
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

async function boot(
  records: readonly (object | string)[],
  format = 'codex',
  spendFromOffset?: number,
  birth = stamp(0),
  secrets: readonly string[] = [],
) {
  const id = ferretId('accounting-fixture');
  const handles = new Map<FerretId, HarnessTranscriptBytes>();
  const data = new Map<FerretId, { bytes: Uint8Array; mtimeMs: number }>();
  const fake = new FakeFerrets();
  const add = (
    name: FerretId,
    lines: readonly (object | string)[],
    ownerCreatedAt: Instant,
    parent?: FerretId,
    offset?: number,
    mtimeMs = 1,
  ) => {
    const bytes = new TextEncoder().encode(
      `${lines.map(r => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n')}\n`,
    );
    data.set(name, { bytes, mtimeMs });
    handles.set(name, {
      format,
      file: `invented-file-${name}`,
      size: bytes.length,
      mtimeMs,
      ownerCreatedAt,
      ...(offset === undefined ? {} : { spendFromOffset: offset }),
      read: async (offset, length) => (data.get(name)?.bytes ?? bytes).slice(offset, offset + length),
      stat: async () => ({
        size: data.get(name)?.bytes.length ?? bytes.length,
        mtimeMs: data.get(name)?.mtimeMs ?? mtimeMs,
      }),
      close: async () => undefined,
    });
    fake.add({
      id: name,
      harness: format === 'codex' ? 'codex' : 'claude-code',
      state: 'working',
      login: 'work',
      createdAt: ownerCreatedAt,
      ...(parent === undefined ? {} : { parent }),
    });
  };
  add(id, records, birth, undefined, spendFromOffset);
  const ferrets = Object.assign(fake, {
    reading: async (id: FerretId) => ({ transcriptBytes: async () => handles.get(id) }) as never,
  });
  const logins = fakeLogins([sampleLogin('work')]);
  logins.setModelPrices(CATALOGS);
  const clock = fixedClock(stamp(100));
  const h = await testHost({
    plugins: [conversation, usage],
    clock,
    secrets,
    fakes: { ferrets, logins, vault: new FakeVault(), asks: new StubAsksV2(), mailbox: new FakeMailbox() },
  });
  return { h, id, add, handles, clock };
}

const human = (n: number) => ({
  type: 'user',
  uuid: `user-${n}`,
  sessionId: 'invented-claude',
  timestamp: stamp(n),
  message: { role: 'user', content: 'Invented accounting prompt.' },
});
const reply = (
  n: number,
  id: string,
  input: number,
  cached: number,
  write: number,
  output: number,
  model = 'claude-sonnet-5-5',
) => ({
  type: 'assistant',
  uuid: `block-${n}`,
  sessionId: 'invented-claude',
  timestamp: stamp(n),
  message: {
    id,
    model,
    role: 'assistant',
    type: 'message',
    content: [{ type: 'text', text: 'Invented reply.' }],
    usage: {
      input_tokens: input,
      output_tokens: output,
      cache_read_input_tokens: cached,
      cache_creation_input_tokens: write,
      cache_creation: { ephemeral_5m_input_tokens: write, ephemeral_1h_input_tokens: 0 },
    },
  },
});

async function assertSpend(h: Awaited<ReturnType<typeof boot>>['h'], id: FerretId, view: ContextAnalysis) {
  const api = h.provided(UsagePort);
  let spend = (await api.sessionSpend([id])).get(id);
  for (let n = 0; n < 200 && spend?.status !== 'read'; n += 1) {
    await new Promise<void>(resolve => setImmediate(resolve));
    spend = (await api.sessionSpend([id])).get(id);
  }
  expect(spend).toMatchObject({
    status: 'read',
    calls: view.kpis.calls,
    inputTokens: view.kpis.tokensIn,
    outputTokens: view.kpis.tokensOut,
    cost: view.kpis.cost,
  });
}

describe('real transcript records through Conversation and both Usage views', () => {
  test('every display field is masked and bounded; correlation ids never leave the real port', async () => {
    // Invented secret crosses the former pre-redaction cut; no real transcript data is used.
    const secret = 'invented-private-value-crossing-the-old-boundary';
    const longBase = `${'a'.repeat(132)}${secret}-tail.txt`;
    const assistant = reply(1, secret, 1, 0, 0, 1);
    const records = [
      human(0),
      {
        ...assistant,
        message: {
          ...assistant.message,
          model: `${secret}${'m'.repeat(200)}`,
          content: [
            {
              type: 'tool_use',
              id: `${secret}-file`,
              name: 'Read',
              input: { file_path: '/invented/private/folder/safe.txt' },
            },
            { type: 'tool_use', id: 'long-file', name: 'Read', input: { file_path: `/invented/private/${longBase}` } },
            {
              type: 'tool_use',
              id: `${secret}-command`,
              name: 'Bash',
              input: { command: `printf --credential ${secret} discarded-argument` },
            },
            { type: 'tool_use', id: 'secret-tool', name: `tool_${secret}`, input: {} },
            {
              type: 'tool_use',
              id: 'query',
              name: 'Search',
              input: { query: `discarded-query ${secret}`, url: `https://invented.example/${secret}` },
            },
          ],
        },
      },
    ];
    const { h, id } = await boot(records, 'claude', undefined, stamp(0), [secret]);
    try {
      const projected = await h.provided(ConversationPort).events!(id);
      expect(projected.ok).toBe(true);
      if (!projected.ok) throw Error(projected.error.message);
      expect(projected.value.events.filter(e => e.kind === 'tool-call')).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ tool: 'Read', target: 'safe.txt' }),
          expect.objectContaining({ tool: 'Bash', target: 'printf' }),
          expect.objectContaining({ tool: 'tool' }),
        ]),
      );
      const response = await h.request('GET', `/v1/ferrets/${id}/context`, { query: { scope: 'self' } });
      expect(response.status).toBe(200);
      for (const value of [projected.value, response.json()]) {
        const serialized = JSON.stringify(value);
        for (const privateText of [
          secret,
          secret.slice(0, 10),
          '/invented/private',
          'discarded-argument',
          'discarded-query',
          'https://invented.example',
          longBase,
        ])
          expect(serialized).not.toContain(privateText);
      }
    } finally {
      await h.stop();
    }
  });

  test('legacy source, fork and fork-of-fork count each request once even while the source continues', async () => {
    const prefix = [human(0), reply(1, 'original', 100, 900, 1_000, 80)];
    const fork = [...prefix, human(11), reply(12, 'child-own', 10, 20, 30, 5)];
    const { h, id, add } = await boot([...prefix, human(23), reply(24, 'source-continues', 2, 0, 0, 2)], 'claude');
    const child = ferretId('legacy-child');
    const grandchild = ferretId('legacy-grandchild');
    add(child, fork, stamp(10), id);
    add(grandchild, [...fork, human(21), reply(22, 'grandchild-own', 3, 0, 0, 3)], stamp(20), child);
    try {
      const response = await h.request('GET', `/v1/ferrets/${id}/context`, { query: { scope: 'pack' } });
      expect(response.status).toBe(200);
      const view = response.json<ContextAnalysis>();
      expect(view.kpis).toMatchObject({
        calls: 4,
        tokensIn: 2_065,
        tokensOut: 90,
        cost: { usdMicros: 5_834, unpricedCalls: 0 },
      });
      expect(view.members.find(m => m.id === child)?.note).toContain('1 earlier call');
      expect(view.members.find(m => m.id === grandchild)?.note).toContain('2 earlier calls');
      for (const member of [id, child, grandchild]) {
        const self = (
          await h.request('GET', `/v1/ferrets/${member}/context`, { query: { scope: 'self' } })
        ).json<ContextAnalysis>();
        await assertSpend(h, member, self);
      }
    } finally {
      await h.stop();
    }
  });

  test('a missing usage timestamp makes only that ferret unknown, leaving the source readable', async () => {
    const { h, id, add } = await boot([human(0), reply(1, 'source', 1, 0, 0, 1)], 'claude');
    const child = ferretId('uncertain-child');
    const { timestamp: _missing, ...withoutTimestamp } = reply(3, 'uncertain', 1, 0, 0, 1);
    add(child, [human(2), withoutTimestamp], stamp(2), id);
    try {
      const view = (
        await h.request('GET', `/v1/ferrets/${id}/context`, { query: { scope: 'pack' } })
      ).json<ContextAnalysis>();
      expect(view.kpis.cost).toMatchObject({ usdMicros: 18, unpricedCalls: 0 });
      expect(view.members.find(m => m.id === child)).toMatchObject({ status: 'unreadable' });
      expect(view.members.find(m => m.id === child)?.note).toContain('timestamp');
      expect(view.partial).not.toBeNull();
      const api = h.provided(UsagePort);
      let spend = (await api.sessionSpend([child])).get(child);
      for (let n = 0; n < 200 && spend?.status !== 'unreadable'; n += 1) {
        await new Promise<void>(resolve => setImmediate(resolve));
        spend = (await api.sessionSpend([child])).get(child);
      }
      expect(spend).toMatchObject({ status: 'unreadable' });
      expect(spend).not.toHaveProperty('cost');
    } finally {
      await h.stop();
    }
  });

  test.each([false, true])(
    'interleaved Claude blocks replace tokens and prices in their original turn, unpriced=%s',
    async unpriced => {
      const records = [
        human(0),
        reply(1, 'first', 100, 900, 1_000, 80),
        human(2),
        reply(3, 'second', 1_000, 0, 0, 50),
        reply(4, 'first', 10, 20, 30, 5),
        ...(unpriced ? [reply(5, 'first', 1, 0, 0, 2, 'unpriced-invented-model')] : []),
      ];
      const { h, id } = await boot(records, 'claude');
      try {
        const response = await h.request('GET', `/v1/ferrets/${id}/context`, { query: { scope: 'self' } });
        expect(response.status).toBe(200);
        const view = response.json<ContextAnalysis>();
        expect(view.kpis).toMatchObject({
          calls: 2,
          tokensIn: unpriced ? 1_001 : 1_060,
          tokensOut: unpriced ? 52 : 55,
          cost: { usdMicros: unpriced ? 3_750 : 3_974, unpricedCalls: unpriced ? 1 : 0 },
        });
        expect(view.turns.find(t => t.n === 1)).toMatchObject({
          calls: 1,
          inNew: unpriced ? 1 : 40,
          inCache: unpriced ? 0 : 20,
          out: unpriced ? 2 : 5,
          costUsdMicros: unpriced ? null : 224,
        });
        await assertSpend(h, id, view);
      } finally {
        await h.stop();
      }
    },
  );

  test('the trusted fork byte boundary preserves copied history as context and excludes its repeated usage from fresh spend', async () => {
    // Deliberately future-dated copied history: timestamps cannot establish ownership of spend.
    const prefix = [human(900), reply(901, 'inherited', 100, 900, 1_000, 80)];
    const boundary = new TextEncoder().encode(`${prefix.map(r => JSON.stringify(r)).join('\n')}\n`).byteLength;
    const { h, id } = await boot(
      [...prefix, human(2), reply(3, 'fresh', 10, 20, 30, 5), reply(4, 'inherited', 100, 900, 1_000, 300)],
      'claude',
      boundary,
    );
    try {
      const response = await h.request('GET', `/v1/ferrets/${id}/context`, { query: { scope: 'self' } });
      expect(response.status).toBe(200);
      const view = response.json<ContextAnalysis>();
      expect(view.kpis).toMatchObject({
        calls: 1,
        turns: 1,
        tokensIn: 60,
        tokensOut: 5,
        cost: { usdMicros: 224, unpricedCalls: 0 },
      });
      expect(view.turns[0]?.contextAfter).toBe(60);
      expect(view.growth.series[0]?.points.map(point => point[1])).toEqual([2_000, 60]);
      await assertSpend(h, id, view);
    } finally {
      await h.stop();
    }
  });

  test.each(['x'.repeat(600_000), 'x:'.repeat(300_000)])(
    'elided identities stay unknown; intact large identities remain bounded and exact',
    async requestId => {
      const elided = !requestId.includes(':');
      const { h, id } = await boot([human(0), reply(1, 'kept', 1, 0, 0, 1), reply(2, requestId, 1, 0, 0, 1)], 'claude');
      try {
        const response = await h.request('GET', `/v1/ferrets/${id}/context`, { query: { scope: 'self' } });
        expect(response.status).toBe(elided ? 503 : 200);
        const api = h.provided(UsagePort);
        let spend = (await api.sessionSpend([id])).get(id);
        for (let n = 0; n < 200 && spend?.status !== (elided ? 'unreadable' : 'read'); n += 1) {
          await new Promise<void>(resolve => setImmediate(resolve));
          spend = (await api.sessionSpend([id])).get(id);
        }
        if (elided) {
          expect(spend).toMatchObject({ status: 'unreadable' });
          expect(spend).not.toHaveProperty('cost');
          expect(spend).not.toHaveProperty('inputTokens');
        } else
          expect(spend).toMatchObject({
            status: 'read',
            calls: 2,
            inputTokens: 2,
            outputTokens: 2,
            cost: { usdMicros: 36 },
          });
      } finally {
        await h.stop();
      }
    },
  );

  test('Codex settings price calls once and a model switch uses Codex cache-read semantics despite zero writes', async () => {
    const { h, id } = await boot(CODEX);
    try {
      const projected = await h.provided(ConversationPort).events!(id);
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

for (const format of ['claude', 'codex']) {
  for (const invalidJson of [false, true]) {
    test(`${format}: a good request beside ${invalidJson ? 'invalid JSON' : 'missing usage'} stays a visible floor in both views`, async () => {
      // Arrange
      const good = format === 'claude' ? [human(0), reply(1, 'complete', 100, 900, 0, 20)] : CODEX.slice(0, 4);
      const incomplete =
        format === 'claude'
          ? {
              ...reply(4, 'missing', 10, 20, 0, 5),
              message: { ...reply(4, 'missing', 10, 20, 0, 5).message, usage: { input_tokens: 10 } },
            }
          : record(4, 'event_msg', {
              type: 'token_count',
              info: {
                total_token_usage: { total_tokens: 2040 },
                last_token_usage: { input_tokens: 1000, output_tokens: 20, reasoning_output_tokens: 5 },
              },
            });
      const { h, id } = await boot([...good, invalidJson ? '{broken complete JSON' : incomplete], format);
      try {
        // Act
        const response = await h.request('GET', `/v1/ferrets/${id}/context`, { query: { scope: 'self' } });
        const view = response.json<ContextAnalysis>();
        const api = h.provided(UsagePort);
        let spend = (await api.sessionSpend([id])).get(id);
        for (let n = 0; n < 200 && spend?.status === 'pending'; n++) {
          await new Promise<void>(resolve => setImmediate(resolve));
          spend = (await api.sessionSpend([id])).get(id);
        }
        // Assert
        expect(response.status).toBe(200);
        expect(view.kpis).toMatchObject({ calls: 1, tokensIn: 1000, tokensOut: 20 });
        expect(view.partial?.why.toLowerCase()).toContain('incomplete usage records');
        expect(view.members[0]?.status).toBe('partial');
        expect(spend).toMatchObject({ status: 'partial', calls: 1, cost: view.kpis.cost });
        if (spend?.status === 'partial') expect(spend.note?.toLowerCase()).toContain('incomplete usage records');
      } finally {
        await h.stop();
      }
    });
  }
}

test('an undated copied request with a trusted byte receipt never becomes spend', async () => {
  // Arrange
  const { timestamp: _at, ...undated } = reply(1, 'carried-undated', 100, 900, 0, 20);
  const prefix = [human(0), undated, reply(2, 'carried-dated', 100, 900, 0, 20)];
  const boundary = new TextEncoder().encode(`${prefix.map(row => JSON.stringify(row)).join('\n')}\n`).byteLength;
  const { h, id } = await boot(prefix, 'claude', boundary);
  try {
    // Act
    const response = await h.request('GET', `/v1/ferrets/${id}/context`, { query: { scope: 'self' } });
    const view = response.json<ContextAnalysis>();
    // Assert
    expect(response.status).toBe(200);
    expect(view.kpis).toMatchObject({ calls: 0, tokensIn: 0, tokensOut: 0, cost: { usdMicros: 0 } });
    expect(view.growth.series[0]?.points).toHaveLength(1);
    expect(view.members[0]?.note).toContain('2 earlier calls');
    await assertSpend(h, id, view);
  } finally {
    await h.stop();
  }
});

test('a same-size early edit outside the tail checkpoint invalidates both views through the real byte reader', async () => {
  // Arrange
  const source = [
    human(0),
    reply(1, 'edited', 100, 900, 0, 20),
    human(2),
    { ...human(3), message: { role: 'user', content: 'padding'.repeat(2000) } },
  ];
  const { h, id, add } = await boot(source, 'claude', 0);
  try {
    const initial = (
      await h.request('GET', `/v1/ferrets/${id}/context`, { query: { scope: 'self' } })
    ).json<ContextAnalysis>();
    await assertSpend(h, id, initial);
    // Same inode token, length and tail bytes; only a leading counter and mtime change.
    add(id, [human(0), reply(1, 'edited', 100, 900, 0, 10), ...source.slice(2)], stamp(0), undefined, 0, 2);
    // Act
    const response = await h.request('GET', `/v1/ferrets/${id}/context`, { query: { scope: 'self' } });
    const view = response.json<ContextAnalysis>();
    // Assert
    expect(response.status).toBe(200);
    expect(view.kpis.tokensOut).toBe(10);
    expect(view.kpis.cost.usdMicros).toBeLessThan(initial.kpis.cost.usdMicros);
    await assertSpend(h, id, view);
  } finally {
    await h.stop();
  }
});

test('one unreadable pack member is omitted while readable members still contribute', async () => {
  // Arrange
  const { h, id, add, handles } = await boot([human(0), reply(1, 'source', 100, 900, 0, 20)], 'claude', 0);
  const child = ferretId('unreadable-child');
  add(child, [human(2), reply(3, 'child', 100, 900, 0, 20)], stamp(2), id, 0);
  const handle = handles.get(child)!;
  handles.set(child, {
    ...handle,
    read: async () => {
      throw new Error('invented refusal');
    },
  });
  try {
    // Act
    const response = await h.request('GET', `/v1/ferrets/${id}/context`, { query: { scope: 'pack' } });
    const view = response.json<ContextAnalysis>();
    // Assert
    expect(response.status).toBe(200);
    expect(view.kpis).toMatchObject({ calls: 1, tokensIn: 1000, tokensOut: 20 });
    expect(view.members.find(member => member.id === child)).toMatchObject({ status: 'unreadable', calls: 0 });
    expect(view.partial).not.toBeNull();
    expect((await h.request('GET', `/v1/ferrets/${child}/context`, { query: { scope: 'self' } })).status).toBe(503);
  } finally {
    await h.stop();
  }
});

test('the real Codex port masks settings, model, timestamps and all correlation metadata across the whole answer', async () => {
  // Arrange: every transcript-owned string field that could escape is planted with the same invented secret.
  const secret = 'invented-codex-metadata-secret';
  const payloads = [
    record(0, 'session_meta', { id: secret, cwd: secret }),
    record(1, 'turn_context', {
      model: secret + 'm'.repeat(200),
      effort: secret,
      service_tier: secret,
      turn_id: secret,
    }),
    record(2, 'event_msg', { type: 'task_started', turn_id: secret }),
    record(3, 'response_item', {
      type: 'function_call',
      name: `tool_${secret}`,
      call_id: secret,
      arguments: JSON.stringify({ command: secret }),
    }),
    record(4, 'response_item', { type: 'function_call_output', call_id: secret, output: secret }),
    tokens(5, 900, 1020),
    record(6, 'event_msg', { type: 'task_complete', turn_id: secret }),
  ].map(row => ({ ...row, timestamp: secret, id: secret, uuid: secret }));
  const { h, id } = await boot(payloads, 'codex', 0, stamp(0), [secret]);
  try {
    // Act
    const projected = await h.provided(ConversationPort).events!(id);
    const response = await h.request('GET', `/v1/ferrets/${id}/context`, { query: { scope: 'self' } });
    // Assert
    expect(projected.ok).toBe(true);
    expect(response.status).toBe(200);
    for (const actual of [projected, response.json()]) expect(JSON.stringify(actual)).not.toContain(secret);
    if (projected.ok) {
      expect(projected.value.events.find(event => event.kind === 'settings')).toMatchObject({
        model: expect.any(String),
        effort: expect.any(String),
        tier: expect.any(String),
      });
      for (const event of projected.value.events) expect(event).not.toHaveProperty('turnId');
    }
  } finally {
    await h.stop();
  }
});

test('an incomplete named replacement across pages removes only its request until a complete record restores it', async () => {
  // Arrange: prime the real reader and both consumers with two complete requests.
  const records: object[] = [human(0), reply(1, 'replaced', 100, 900, 0, 20), reply(2, 'neighbor', 10, 0, 0, 5)];
  const { h, id, add, clock } = await boot(records, 'claude', 0);
  const context = async () =>
    (await h.request('GET', `/v1/ferrets/${id}/context`, { query: { scope: 'self' } })).json<ContextAnalysis>();
  try {
    await assertSpend(h, id, await context());
    const incomplete = reply(3, 'replaced', 100, 900, 0, 20);
    records.push({
      ...incomplete,
      message: { ...incomplete.message, usage: { input_tokens: 1 } },
    });
    add(id, records, stamp(0), undefined, 0, 2);
    // Act / Assert: the next page invalidates the named contribution, preserving its complete neighbor.
    const floor = await context();
    expect(floor.kpis).toMatchObject({ calls: 1, tokensIn: 10, tokensOut: 5, cost: { usdMicros: 105 } });
    expect(floor.partial).not.toBeNull();
    await clock.advance(10_001);
    const api = h.provided(UsagePort);
    let spend = (await api.sessionSpend([id])).get(id);
    for (let n = 0; n < 200 && spend?.status !== 'partial'; n++) {
      await new Promise<void>(resolve => setImmediate(resolve));
      spend = (await api.sessionSpend([id])).get(id);
    }
    expect(spend).toMatchObject({
      status: 'partial',
      calls: 1,
      inputTokens: 10,
      outputTokens: 5,
      cost: floor.kpis.cost,
    });
    // A complete later page restores the original request exactly once and clears its uncertainty.
    records.push(reply(4, 'replaced', 1, 0, 0, 2));
    add(id, records, stamp(0), undefined, 0, 3);
    const restored = await context();
    expect(restored.partial).toBeNull();
    expect(restored.kpis).toMatchObject({ calls: 2, tokensIn: 11, tokensOut: 7, cost: { usdMicros: 138 } });
    await clock.advance(10_001);
    await assertSpend(h, id, restored);
  } finally {
    await h.stop();
  }
});

test('a real transcript growing during every page reaches its end through FoldReads without restarting', async () => {
  // Arrange: each real descriptor read is followed by an append after parsing, for three successive pages.
  const rows = (n: number) => [
    { ...human(n * 2), message: { role: 'user', content: 'invented padding '.repeat(600) } },
    reply(n * 2 + 1, `page-${n}`, 1, 0, 0, 1),
  ];
  const encode = (records: readonly object[]) => records.map(record => JSON.stringify(record)).join('\n') + '\n';
  const folder = await mkdtemp(join(tmpdir(), 'context-live-append-'));
  const path = join(folder, 'session.jsonl');
  const fd = await open(path, 'w+');
  await fd.write(encode(rows(0)));
  const { h, id, handles } = await boot(rows(0), 'claude', 0);
  const starts: number[] = [];
  let parsed = false;
  let validations = 0;
  let appends = 0;
  let closed = false;
  const close = async () => {
    if (!closed) {
      closed = true;
      await fd.close();
    }
  };
  handles.set(id, {
    ...handles.get(id)!,
    read: async (offset, length) => {
      const bytes = new Uint8Array(length);
      const read = await fd.read(bytes, 0, length, offset);
      if (length > 4096) {
        starts.push(offset);
        parsed = true;
        validations = 0;
      }
      return bytes.subarray(0, read.bytesRead);
    },
    stat: async () => {
      const stat = await fd.stat();
      if (parsed && ++validations === 2 && appends < 3) {
        await appendFile(path, encode(rows(++appends)));
        parsed = false;
      }
      return { size: stat.size, mtimeMs: stat.mtimeMs };
    },
    close,
  });
  try {
    // Act
    const response = await h.request('GET', `/v1/ferrets/${id}/context`, { query: { scope: 'self' } });
    // Assert: one forward pass accounts for every request once, including the last append.
    expect(response.status).toBe(200);
    expect(response.json<ContextAnalysis>()).toMatchObject({
      partial: null,
      kpis: { calls: 4, tokensIn: 4, tokensOut: 4 },
    });
    expect(appends).toBe(3);
    expect(starts).toHaveLength(4);
    expect(starts[0]).toBe(0);
    expect(starts.slice(1).every((offset, index) => offset > starts[index]!)).toBe(true);
  } finally {
    await h.stop();
    await close();
    await rm(folder, { recursive: true, force: true });
  }
});

test('a validation-only read that saw an append keeps it, so a later same-size edit discards the old accounting', async () => {
  // Arrange: a real file whose early counter sits outside the 4 KiB tail checkpoint; one full read folds it (S0).
  const encode = (records: readonly object[]) => records.map(record => JSON.stringify(record)).join('\n') + '\n';
  const padding = { ...human(3), message: { role: 'user', content: 'invented padding '.repeat(600) } };
  const source = [human(0), reply(1, 'edited', 100, 900, 0, 20), human(2), padding];
  const folder = await mkdtemp(join(tmpdir(), 'context-validate-only-'));
  const path = join(folder, 'session.jsonl');
  const fd = await open(path, 'w+');
  await fd.write(encode(source));
  await utimes(path, 1, 1);
  const { h, id, handles } = await boot(source, 'claude', 0);
  handles.set(id, {
    ...handles.get(id)!,
    read: async (offset, length) => {
      const bytes = new Uint8Array(length);
      const read = await fd.read(bytes, 0, length, offset);
      return bytes.subarray(0, read.bytesRead);
    },
    stat: async () => {
      const stat = await fd.stat();
      return { size: stat.size, mtimeMs: stat.mtimeMs };
    },
    close: async () => undefined,
  });
  const conversationPort = h.provided(ConversationPort);
  let now = 0;
  const reads = new FoldReads({
    events: async (ferret, options) => await conversationPort.events!(ferret, options),
    store: new MemoryFoldCache(),
    nowMs: () => now,
    yieldToLoop: async () => undefined,
    pageBytes: 1 << 20,
  });
  const read = async (bytes: number) =>
    await reads.read(id, CATALOG, false, { bytes, deadline: Number.MAX_SAFE_INTEGER });
  try {
    expect((await read(1 << 30)).fold.totals).toMatchObject({ calls: 1, out: 20 });
    // Act 1: the file grows to S1, then an exhausted budget makes the next read validation-only: it sees S1.
    await appendFile(path, encode([reply(4, 'later', 10, 0, 0, 5)]));
    const probe = await read(0);
    expect(probe).toMatchObject({ status: 'partial', limited: true });
    expect(probe.fold.totals.out).toBe(20);
    // Act 2: later, ONLY the early counter changes (same width, so the size stays S1) and the mtime moves.
    const grown = await readFile(path, 'utf8');
    const edited = grown.replace('"output_tokens":20', '"output_tokens":10');
    expect(Buffer.byteLength(edited)).toBe(Buffer.byteLength(grown));
    await writeFile(path, edited);
    await utimes(path, 9, 9);
    now += 61_000;
    // Assert: the stale prefix is discarded and rebuilt: 10 + 5, never the old 20 plus the suffix.
    const next = await read(1 << 30);
    expect(next.status).toBe('read');
    expect(next.fold.totals).toMatchObject({ calls: 2, out: 15 });
  } finally {
    await h.stop();
    await fd.close();
    await rm(folder, { recursive: true, force: true });
  }
});

describe('what each kind of command cost, through the real reader', () => {
  const explained = (view: ContextAnalysis): number =>
    view.commands.otherInputUsdMicros +
    view.commands.rows.reduce((sum, row) => sum + (row.usdFirst ?? 0) + (row.usdCarried ?? 0), 0);

  test('Claude: a test run and a file read are counted, priced and timed, and say nothing of what they were', async () => {
    const first = reply(1, 'r1', 100, 0, 900, 10);
    const result = (n: number, id: string, text: string) => ({
      type: 'user',
      uuid: `result-${n}`,
      sessionId: 'invented-claude',
      timestamp: stamp(n),
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] },
    });
    const { h, id } = await boot(
      [
        human(0),
        {
          ...first,
          message: {
            ...first.message,
            content: [
              {
                type: 'tool_use',
                id: 't1',
                name: 'Bash',
                input: { command: 'cd /invented/dir && bun test invented-secret.test.ts' },
              },
              { type: 'tool_use', id: 't2', name: 'Read', input: { file_path: '/invented/dir/private.ts' } },
            ],
          },
        },
        result(4, 't1', 'x'.repeat(4_000)),
        result(5, 't2', 'y'.repeat(2_000)),
        reply(6, 'r2', 50, 1_000, 0, 10),
      ],
      'claude',
    );
    try {
      const view = (
        await h.request('GET', `/v1/ferrets/${id}/context`, { query: { scope: 'self' } })
      ).json<ContextAnalysis>();
      expect(CommandCostSchema.parse(view.commands)).toEqual(view.commands);
      expect(view.commands.rows.map(row => [row.group, row.runs, row.totalMs])).toEqual([
        ['test', 1, 3_000],
        ['read', 1, 4_000],
      ]);
      expect(view.commands.rows.every(row => row.outputTokens.tokens > 0 && (row.usdFirst ?? 0) > 0)).toBe(true);
      expect(view.commands.inputUsdMicros).toBeGreaterThan(0);
      expect(view.commands.inputUsdMicros).toBeLessThanOrEqual(view.kpis.cost.usdMicros);
      expect(explained(view)).toBe(view.commands.inputUsdMicros);
      const said = JSON.stringify(view.commands);
      for (const text of ['invented', 'private.ts', 'bun', 'Bash', '/invented']) expect(said).not.toContain(text);
    } finally {
      await h.stop();
    }
  });

  test('Codex code mode: one script that starts two commands is ONE run, from its call to the LAST end, failed if any failed', async () => {
    const script = (body: string): string => body;
    const parts = (...texts: string[]) => [
      { type: 'input_text', text: 'Script completed\nWall time 1.0 seconds\nOutput:\n' },
      ...texts.map(text => ({ type: 'input_text', text })),
    ];
    const entry = (extra: object) =>
      JSON.stringify({ chunk_id: 'ab12cd', wall_time_seconds: 1, original_token_count: 5, output: '…', ...extra });
    const exec = (n: number, id: string, input: string) =>
      record(n, 'response_item', { type: 'custom_tool_call', status: 'completed', call_id: id, name: 'exec', input });
    const out = (n: number, id: string, output: unknown) =>
      record(n, 'response_item', { type: 'custom_tool_call_output', call_id: id, output });
    const { h, id } = await boot([
      record(0, 'session_meta', { id: 'invented-rollout', model_provider: 'openai' }),
      record(1, 'turn_context', { model: 'gpt-6.2-sol', effort: 'high' }),
      record(2, 'event_msg', { type: 'task_started', turn_id: 'turn-one' }),
      tokens(3, 0, 1_020),
      exec(
        4,
        'c1',
        script(
          'tools.exec_command({"cmd":"bun test invented-a.test.ts"});\ntools.exec_command({"cmd":"bun test invented-b.test.ts"});',
        ),
      ),
      out(5, 'c1', parts(entry({ session_id: 1 }), entry({ session_id: 2 }))),
      exec(6, 'p1', script('tools.write_stdin({"session_id": 1}); tools.write_stdin({"session_id": 2});')),
      // session 1 ended with a failure, session 2 runs on
      out(20, 'p1', parts(entry({ exit_code: 1 }), entry({ session_id: 2 }))),
      exec(21, 'p2', script('tools.write_stdin({"session_id": 2});')),
      out(30, 'p2', parts(entry({ exit_code: 0 }))),
      tokens(31, 900, 2_040),
      record(32, 'event_msg', { type: 'task_complete', turn_id: 'turn-one' }),
    ]);
    try {
      const view = (
        await h.request('GET', `/v1/ferrets/${id}/context`, { query: { scope: 'self' } })
      ).json<ContextAnalysis>();
      expect(view.commands.rows.map(row => [row.group, row.runs, row.failed, row.totalMs, row.endUnknown])).toEqual([
        ['test', 1, 1, 26_000, 0],
      ]);
      expect(explained(view)).toBe(view.commands.inputUsdMicros);
    } finally {
      await h.stop();
    }
  });

  test('Codex through the real reader: a session that comes back in a script naming no poll is the same command (N); a cell that becomes a session too', async () => {
    const entry = (extra: object) =>
      JSON.stringify({ chunk_id: 'ab12cd', wall_time_seconds: 1, original_token_count: 5, output: '…', ...extra });
    const header = 'Script completed\nWall time 1.0 seconds\nOutput:\n';
    const parts = (...texts: string[]) => [header, ...texts].map(text => ({ type: 'input_text', text }));
    const exec = (n: number, id: string, input: string) =>
      record(n, 'response_item', { type: 'custom_tool_call', status: 'completed', call_id: id, name: 'exec', input });
    const out = (n: number, id: string, output: unknown) =>
      record(n, 'response_item', { type: 'custom_tool_call_output', call_id: id, output });
    const { h, id } = await boot([
      record(0, 'session_meta', { id: 'invented-rollout', model_provider: 'openai' }),
      record(1, 'turn_context', { model: 'gpt-6.2-sol', effort: 'high' }),
      record(2, 'event_msg', { type: 'task_started', turn_id: 'turn-one' }),
      tokens(3, 0, 1_020),
      // 1. a test started in a script: it runs under session 7
      exec(4, 'c1', 'tools.exec_command({"cmd":"bun test invented-a.test.ts"});'),
      out(5, 'c1', parts(entry({ session_id: 7 }))),
      // 2. a script that writes to the session held in a variable: it names no poll, and the session comes back
      exec(6, 'c2', 'const s = sessionOf(); await tools.write_stdin({session_id: s, chars: ""});'),
      out(7, 'c2', parts(entry({ session_id: 7 }))),
      // 3. a second test, left running in a CELL that a wait turns into a session
      exec(8, 'c3', 'tools.exec_command({"cmd":"bun test invented-b.test.ts"});'),
      out(9, 'c3', 'Script running with cell ID 5\nWall time 1.0 seconds\nOutput:\n'),
      exec(10, 'c4', 'await tools.wait({"cell_id": 5});'),
      out(11, 'c4', parts(entry({ session_id: 9 }))),
      // 4. both end
      exec(20, 'c5', 'await tools.write_stdin({"session_id": 7}); await tools.write_stdin({"session_id": 9});'),
      out(30, 'c5', parts(entry({ exit_code: 0 }), entry({ exit_code: 0 }))),
      tokens(31, 900, 2_040),
      record(32, 'event_msg', { type: 'task_complete', turn_id: 'turn-one' }),
    ]);
    try {
      const view = (
        await h.request('GET', `/v1/ferrets/${id}/context`, { query: { scope: 'self' } })
      ).json<ContextAnalysis>();
      // two tests, no row for the script that only carried the first one on; the first from 4 to 30, the second from 8 to 30
      expect(view.commands.rows.map(row => [row.group, row.runs, row.failed, row.totalMs, row.endUnknown])).toEqual([
        ['test', 2, 0, 26_000 + 22_000, 0],
      ]);
    } finally {
      await h.stop();
    }
  });

  test('Codex: a command run through exec_command is a run of its group, from its call to its output', async () => {
    const { h, id } = await boot([
      record(0, 'session_meta', { id: 'invented-rollout', model_provider: 'openai' }),
      record(1, 'turn_context', { model: 'gpt-6.2-sol', effort: 'high' }),
      record(2, 'event_msg', { type: 'task_started', turn_id: 'turn-one' }),
      tokens(3, 0, 1_020),
      record(4, 'response_item', {
        type: 'function_call',
        call_id: 'c1',
        name: 'exec_command',
        arguments: JSON.stringify({ cmd: 'bun test invented-secret.test.ts', workdir: '/invented/dir' }),
      }),
      record(9, 'response_item', {
        type: 'function_call_output',
        call_id: 'c1',
        output: `Process exited with code 1\nOutput:\n${'z'.repeat(3_000)}`,
      }),
      tokens(10, 900, 2_040),
      record(11, 'event_msg', { type: 'task_complete', turn_id: 'turn-one' }),
    ]);
    try {
      const view = (
        await h.request('GET', `/v1/ferrets/${id}/context`, { query: { scope: 'self' } })
      ).json<ContextAnalysis>();
      expect(view.commands.rows.map(row => [row.group, row.runs, row.failed, row.totalMs])).toEqual([
        ['test', 1, 1, 5_000],
      ]);
      expect(explained(view)).toBe(view.commands.inputUsdMicros);
      expect(view.commands.inputUsdMicros).toBeGreaterThan(0);
      const said = JSON.stringify(view.commands);
      for (const text of ['invented', 'bun', 'exec_command', '/invented']) expect(said).not.toContain(text);
    } finally {
      await h.stop();
    }
  });
});
