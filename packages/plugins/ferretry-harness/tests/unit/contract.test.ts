import { describe, expect, test } from 'bun:test';
import {
  AcpRecordSchema,
  AppRefSchema as AcpAppRefSchema,
  MAX_APP_RESOURCE_BYTES,
  MAX_LINE_BYTES,
  MAX_COUNT as ACP_MAX_COUNT,
} from '@ferretry/plugin-acp/contract';
import {
  AGENT_ENV,
  AppCallParamsSchema,
  AppCallRequestSchema,
  AppCallResponseSchema,
  AppCallResultSchema,
  AppResourceSchema,
  AcpMcpServerSpecSchema,
  AppRefSchema,
  MAX_APP_BYTES,
  MAX_APP_CALL_BYTES,
  MAX_COUNT,
  CompactionMetaSchema,
  FERRETRY_HARNESS,
  HARNESS_KEYS,
  META_NS,
  ProviderError,
  type AfterTurnInput,
  type ModeDriver,
  type PrepareCallInput,
  ProviderPlanSchema,
  PROVIDER_PLAN_FILE,
  ResumeMetaSchema,
  STRONG_MODELS,
  SUBSCRIPTION_REFUSAL,
  UpdateMetaSchema,
  isStrongModel,
  keyOfMode,
  metaOf,
  modeOfKey,
  parseAgentEnv,
  readMeta,
} from '../../contract/index.ts';

/** Compares without asking the compiler to relate a widened fixture to the schema's literal types. */
const same = (actual: unknown, expected: unknown): void => {
  expect(actual).toEqual(expected);
};
const SHA = 'a'.repeat(64);
const app = {
  server: 'maps',
  tool: 'show-map',
  resourceUri: 'ui://maps/view',
  sha256: SHA,
  bytes: 1200,
  csp: { connectDomains: ['https://tiles.example'] },
  prefersBorder: true,
};
const AT = '2026-12-08T10:00:00.000Z';

describe('names', () => {
  test('the two harness keys, the mode they run and back', () => {
    expect(HARNESS_KEYS).toEqual({ free: 'ferretry-free', strict: 'ferretry-strict' });
    expect(keyOfMode('free')).toBe('ferretry-free');
    expect(modeOfKey('ferretry-strict')).toBe('strict');
    expect(modeOfKey('dsh')).toBeUndefined();
    expect(FERRETRY_HARNESS).toBe('ferretry-harness');
    expect(META_NS).toBe('ferretry.dev');
    expect(PROVIDER_PLAN_FILE).toBe('provider-plan.json');
  });
  test('the subscription sentence is one sentence that names Claude Code', () => {
    expect(SUBSCRIPTION_REFUSAL).toContain('Claude Code');
    expect(SUBSCRIPTION_REFUSAL.match(/[.;]/gu)?.length).toBe(2);
  });
  test('the strong list matches the named families and not a small model', () => {
    expect(STRONG_MODELS.length).toBeGreaterThan(0);
    for (const id of [
      'claude-opus-5-5',
      'claude-sonnet-4-5-20250929',
      'gpt-5.2',
      'deepseek-v4-pro',
      'glm-5.1',
      'kimi-k3',
    ])
      expect(isStrongModel(id)).toBe(true);
    for (const id of ['claude-haiku-5-5', 'gpt-4o-mini', 'deepseek-v4-flash', 'glm-4.6', 'qwen3-8b'])
      expect(isStrongModel(id)).toBe(false);
  });
});

describe('the agent environment', () => {
  test('reads mode and home', () => {
    const parsed = parseAgentEnv({ [AGENT_ENV.mode]: 'strict', [AGENT_ENV.home]: '/h/home', OTHER: 'x' });
    expect(parsed).toEqual({
      ok: true,
      env: {
        mode: 'strict',
        home: '/h/home',
        readable: [],
        vars: { FY_AGENT_MODE: 'strict', FY_AGENT_HOME: '/h/home', OTHER: 'x' },
      },
    });
  });
  test('reads the hand-off folders, and refuses one that is not absolute', () => {
    const launch = { FY_AGENT_MODE: 'free', FY_AGENT_HOME: '/h' };
    const parsed = parseAgentEnv({ ...launch, FY_AGENT_READABLE: '/s/turns:/s/channel' });
    expect(parsed.ok && parsed.env.readable).toEqual(['/s/turns', '/s/channel']);
    expect(parseAgentEnv({ ...launch, FY_AGENT_READABLE: '/s/turns:channel' }).ok).toBe(false);
  });
  test('refuses a bad mode and a relative home with one sentence', () => {
    for (const vars of [
      { FY_AGENT_MODE: 'wild', FY_AGENT_HOME: '/h' },
      { FY_AGENT_MODE: 'free', FY_AGENT_HOME: 'rel' },
      {},
    ]) {
      const parsed = parseAgentEnv(vars);
      expect(parsed.ok).toBe(false);
    }
  });
});

describe('provider plan', () => {
  test('round-trips, names only', () => {
    const plan = {
      wire: 'openai-chat',
      keyVar: 'DEEPSEEK_API_KEY',
      baseUrlVar: 'DEEPSEEK_BASE_URL',
      defaultModel: 'deepseek-v4-pro',
    };
    same(ProviderPlanSchema.parse(JSON.parse(JSON.stringify(plan))), plan);
  });
  test('refuses an unknown wire, a value in place of a name, and extra keys', () => {
    expect(ProviderPlanSchema.safeParse({ wire: 'grpc', keyVar: 'K' }).success).toBe(false);
    expect(ProviderPlanSchema.safeParse({ wire: 'openai-chat', keyVar: 'sk-abc def' }).success).toBe(false);
    expect(ProviderPlanSchema.safeParse({ wire: 'openai-chat', keyVar: 'K', key: 'sk-1' }).success).toBe(false);
    // The renewal marker is one word and nothing else: no value, no other renewal.
    expect(
      ProviderPlanSchema.parse({ wire: 'openai-responses', keyVar: 'OPENAI_API_KEY', renew: 'chatgpt' }).renew,
    ).toBe('chatgpt');
    expect(ProviderPlanSchema.safeParse({ wire: 'openai-responses', keyVar: 'K', renew: 'other' }).success).toBe(false);
  });
  test('a provider error is one sentence with a kind', () => {
    const error = new ProviderError('The provider rejected the key.', 'auth', { status: 401 });
    expect(error.sentence).toBe(error.message);
    expect(error.kind).toBe('auth');
  });
});

describe('app reference and the ACP record kinds', () => {
  test('an app ref round-trips; a non-ui resource, a bad hash and an oversize app are refused', () => {
    expect(AppRefSchema.parse(JSON.parse(JSON.stringify(app)))).toEqual(app);
    expect(AppRefSchema.safeParse({ ...app, resourceUri: 'https://x' }).success).toBe(false);
    expect(AppRefSchema.safeParse({ ...app, sha256: 'xyz' }).success).toBe(false);
    expect(AppRefSchema.safeParse({ ...app, bytes: 3 * 1024 * 1024 }).success).toBe(false);
  });
  test('the new record kinds and an optional seq on the old ones; dsh records still parse', () => {
    const records = [
      { v: 1, at: AT, kind: 'app', id: 't1', app, seq: 4 },
      { v: 1, at: AT, kind: 'compaction', trigger: 'auto', tokensBefore: 90_000, tokensAfter: 12_000, seq: 9 },
      { v: 1, at: AT, kind: 'assistant', text: 'hi', seq: 2 },
      { v: 1, at: AT, kind: 'tool', id: 't1', seq: 3 },
      { v: 1, at: AT, kind: 'tool-update', id: 't1', status: 'completed', seq: 5 },
      { v: 1, at: AT, kind: 'turn', state: 'completed', seq: 6 },
      { v: 1, at: AT, kind: 'user', text: 'no seq' },
    ];
    for (const record of records) same(AcpRecordSchema.parse(JSON.parse(JSON.stringify(record))), record);
    expect(AcpRecordSchema.safeParse({ v: 1, at: AT, kind: 'user', text: 'x', seq: 0 }).success).toBe(false);
  });
});

describe('the ACP _meta extension', () => {
  test('update meta: seq, app, compaction', () => {
    const meta = { seq: 7, app, compaction: { trigger: 'overflow', tokensBefore: 5, tokensAfter: 1 } };
    same(UpdateMetaSchema.parse(JSON.parse(JSON.stringify(meta))), meta);
    expect(UpdateMetaSchema.safeParse({ seq: 0 }).success).toBe(false);
    expect(UpdateMetaSchema.safeParse({ seq: MAX_COUNT }).success).toBe(true);
    expect(UpdateMetaSchema.safeParse({ seq: MAX_COUNT + 1 }).success).toBe(false);
    expect(UpdateMetaSchema.safeParse({ sneaky: 1 }).success).toBe(false);
    expect(CompactionMetaSchema.safeParse({ trigger: 'whenever' }).success).toBe(false);
  });
  test('resume meta carries lastSeq (0 = nothing recorded)', () => {
    expect(ResumeMetaSchema.parse({ lastSeq: 0 })).toEqual({ lastSeq: 0 });
    expect(ResumeMetaSchema.safeParse({ lastSeq: -1 }).success).toBe(false);
  });
  test('metaOf and readMeta agree; a foreign or malformed _meta reads as nothing', () => {
    expect(readMeta(metaOf({ seq: 3 }), UpdateMetaSchema)).toEqual({ seq: 3 });
    expect(readMeta({ other: { seq: 3 } }, UpdateMetaSchema)).toBeUndefined();
    expect(readMeta({ [META_NS]: { seq: 'three' } }, UpdateMetaSchema)).toBeUndefined();
    expect(readMeta(undefined, UpdateMetaSchema)).toBeUndefined();
  });
});

describe('the MCP App routes', () => {
  test('the stored page answer', () => {
    expect(AppResourceSchema.parse({ html: '<p>hi</p>' })).toEqual({ html: '<p>hi</p>' });
    expect(AppResourceSchema.safeParse({ html: '<p/>', extra: 1 }).success).toBe(false);
    expect(AppResourceSchema.safeParse({ html: 'a'.repeat(MAX_APP_BYTES) }).success).toBe(true);
    expect(AppResourceSchema.safeParse({ html: 'a'.repeat(MAX_APP_BYTES + 1) }).success).toBe(false);
  });
  test('a tools/call and a resources/read request; nothing else is relayed', () => {
    const call = { method: 'tools/call', params: { name: 'refresh', arguments: { n: 1 } } };
    const read = { method: 'resources/read', params: { uri: 'ui://maps/view' } };
    same(AppCallRequestSchema.parse(call), call);
    expect(AppCallRequestSchema.parse({ method: 'tools/call', params: { name: 'x' } })).toEqual({
      method: 'tools/call',
      params: { name: 'x' },
    });
    same(AppCallRequestSchema.parse(read), read);
    expect(
      AppCallRequestSchema.safeParse({ method: 'resources/read', params: { uri: 'file:///etc/passwd' } }).success,
    ).toBe(false);
    expect(AppCallRequestSchema.safeParse({ method: 'sampling/createMessage', params: {} }).success).toBe(false);
    expect(
      AppCallRequestSchema.safeParse({ method: 'tools/call', params: { name: 'x', server: 'other' } }).success,
    ).toBe(false);
  });
  test('the answer carries a masked tool or resource result', () => {
    const tool = { result: { content: [{ type: 'text', text: 'ok' }], isError: false, structuredContent: { a: 1 } } };
    const resource = {
      result: { contents: [{ uri: 'ui://maps/view', mimeType: 'text/html;profile=mcp-app', text: '<p/>' }] },
    };
    expect(AppCallResponseSchema.parse(JSON.parse(JSON.stringify(tool)))).toEqual(tool);
    expect(AppCallResponseSchema.parse(resource)).toEqual(resource);
    expect(AppCallResponseSchema.safeParse({ result: { nonsense: true } }).success).toBe(false);
    expect(AppCallResultSchema).toBe(AppCallResponseSchema);
  });
  test('the runner → agent params add the app hash to the same request', () => {
    const params = { sha256: SHA, method: 'tools/call', params: { name: 'refresh' } };
    same(AppCallParamsSchema.parse(params), params);
    expect(AppCallParamsSchema.safeParse({ method: 'tools/call', params: { name: 'refresh' } }).success).toBe(false);
  });
  test("the params carry the app record's server (optional on the wire, required by the agent), and the answer may name the tool", () => {
    const named = { sha256: SHA, server: 'charts', method: 'tools/call', params: { name: 'refresh' } };
    same(AppCallParamsSchema.parse(named), named);
    const read = { sha256: SHA, server: 'charts', method: 'resources/read', params: { uri: 'ui://charts/x' } };
    same(AppCallParamsSchema.parse(read), read);
    expect(AppCallParamsSchema.safeParse({ ...named, server: '' }).success).toBe(false);
    expect(AppCallParamsSchema.safeParse({ ...named, server: 'x'.repeat(201) }).success).toBe(false);
    const answer = { result: { content: [{ type: 'text', text: 'ok' }] }, tool: 'refresh' };
    expect(AppCallResponseSchema.parse(answer)).toEqual(answer);
    expect(AppCallResponseSchema.safeParse({ ...answer, tool: '' }).success).toBe(false);
    expect(AppCallResponseSchema.safeParse({ ...answer, arguments: {} }).success).toBe(false);
  });
});

describe('MCP servers as session/new spells them', () => {
  test('a stdio and an http server', () => {
    const stdio = { name: 'git', command: '/usr/bin/git-mcp', args: ['--x'], env: [{ name: 'A', value: 'b' }] };
    const http = {
      type: 'http',
      name: 'docs',
      url: 'https://x.example/mcp',
      headers: [{ name: 'Authorization', value: 'Bearer t' }],
    };
    expect(AcpMcpServerSpecSchema.parse(stdio)).toEqual(stdio);
    same(AcpMcpServerSpecSchema.parse(http), http);
    expect(AcpMcpServerSpecSchema.safeParse({ name: 'x', command: '/x', args: [], env: { A: 'b' } }).success).toBe(
      false,
    );
  });
});

describe('the one app reference, held by two contracts', () => {
  test('the runner and the harness agree on the bound and on every sample', () => {
    expect(MAX_APP_BYTES).toBe(MAX_APP_RESOURCE_BYTES);
    expect(MAX_COUNT).toBe(ACP_MAX_COUNT);
    expect(MAX_APP_CALL_BYTES).toBe(4 * 1024 * 1024);
    expect(MAX_APP_CALL_BYTES * 2).toBeLessThanOrEqual(MAX_LINE_BYTES);
    const samples: unknown[] = [
      app,
      { ...app, csp: undefined, prefersBorder: undefined },
      { ...app, resourceUri: 'https://x' },
      { ...app, sha256: 'xyz' },
      { ...app, bytes: MAX_APP_BYTES },
      { ...app, bytes: MAX_APP_BYTES + 1 },
      { ...app, extra: 1 },
      { ...app, csp: { connectDomains: [''] } },
      { ...app, serverDigest: 'abcdef0123456789' },
      { ...app, serverDigest: 'short' },
      { ...app, serverDigest: 'd'.repeat(129) },
    ];
    for (const sample of samples)
      expect(AppRefSchema.safeParse(sample).success).toBe(AcpAppRefSchema.safeParse(sample).success);
  });
});

describe('what the loop tells a mode', () => {
  test('prepareCall and afterTurn carry the turn, the context size, the last usage and the totals; afterTurn is optional', async () => {
    const totals = { inputTokens: 10, outputTokens: 5, cachedInputTokens: 2, costUsd: 0.01 };
    const prepare: PrepareCallInput = {
      messages: [],
      step: 1,
      maxSteps: 10,
      turn: 2,
      contextTokens: 1234,
      lastUsage: { input: 10, output: 5, cacheRead: 2, cacheWrite: 0 },
      totals,
      signal: new AbortController().signal,
    };
    const after: AfterTurnInput = { turn: 2, totals, elapsedMs: 900 };
    const seen: AfterTurnInput[] = [];
    const bare: Pick<ModeDriver, 'afterTurn'> = {};
    const full: Pick<ModeDriver, 'afterTurn'> = { afterTurn: async input => void seen.push(input) };
    await bare.afterTurn?.(after);
    await full.afterTurn?.(after);
    expect(prepare.totals.cachedInputTokens).toBe(2);
    expect(seen).toEqual([after]);
  });
});
