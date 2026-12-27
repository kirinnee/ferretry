import { definePort } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { Logins, type LoginKind } from '@ferretry/core-ferrets/contract';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { expect, test } from 'bun:test';
import type { LoginFile, ProviderPlan } from '../../contract/index.ts';
import { LoginsPort } from '../../contract/index.ts';
import { fakeLogins } from '../../contract/testing/index.ts';
import daemon from '../../daemon/index.ts';
import { loginKinds } from '../../daemon/lib/kinds.ts';
import { builtInPresets } from '../../daemon/lib/presets/catalog.ts';
import { credentialFromPreset } from '../../daemon/lib/presets/login.ts';
import { type ProviderPreset, presetHarnesses } from '../../daemon/lib/presets/schema.ts';
import {
  ANTHROPIC_SUBSCRIPTION_SENTENCE,
  OPENAI_SUBSCRIPTION_SENTENCE,
  ferretryHarnessKeys,
  planProvider,
} from '../../daemon/lib/provider-plan/index.ts';
import { emptyVault } from '../support/fake-vault.ts';
import { err } from '@ferretry/std';

/**
 * THE BUILT-IN AGENT'S PROVIDER PLAN: the wire and the NAMES of the variables that hold a login's key and base URL, read from
 * the login's file and its preset halves. No value is ever in one, and a login it cannot plan is one plain sentence.
 */

/** A secret NAME no plain setting could be mistaken for, so a leak is found by searching the plan for it. */
const SENTINEL = 'SENTINELZZ';

/** The login a person makes from `preset`: every secret a `${secret:…}` reference, every plain value filled. */
function loginOf(preset: ProviderPreset): LoginFile {
  const env: Record<string, string> = {};
  for (const harness of presetHarnesses(preset)) {
    for (const [name, variable] of Object.entries(preset.halves[harness]?.env ?? {})) {
      env[name] =
        variable.secretName !== undefined
          ? `\${secret:${SENTINEL}_${variable.secretName}}`
          : variable.value === undefined || variable.value === ''
            ? 'sample'
            : variable.value;
    }
  }
  const kind = preset.cloudCredential?.kinds[0];
  const cloudCredential =
    kind === undefined
      ? undefined
      : kind === 'aws-profile'
        ? 'aws-profile:dev'
        : kind === 'gcloud-adc'
          ? 'gcloud-adc'
          : 'azure-cli';
  const credential = credentialFromPreset(preset, {
    env,
    ...(cloudCredential === undefined ? {} : { cloudCredential }),
  });
  // A file's `harness` is the plugin key; the planner reads the stored word, as the daemon does.
  return credential as unknown as LoginFile;
}

const presets = builtInPresets();

test('every built-in preset yields a plan or ONE sentence, and a plan names variables only', () => {
  expect(presets.length).toBeGreaterThanOrEqual(22);
  const planned: string[] = [];
  const refused: string[] = [];
  for (const preset of presets) {
    const login = loginOf(preset) as unknown as Parameters<typeof planProvider>[1];
    const outcome = planProvider(preset.id, login);
    (outcome.ok ? planned : refused).push(preset.id);
    if (!outcome.ok) {
      expect(outcome.error, preset.id).toMatch(/^[^\n]+$/u);
      expect(outcome.error.length, preset.id).toBeLessThan(300);
      expect(outcome.error, preset.id).not.toContain(SENTINEL);
      expect(outcome.error, preset.id).not.toContain('${');
      continue;
    }
    const plan = outcome.value;
    // The property: nothing a login holds that is a secret — a reference, or the name behind one — is in the plan.
    const text = JSON.stringify(plan);
    expect(text, preset.id).not.toContain(SENTINEL);
    expect(text, preset.id).not.toContain('${');
    expect(text, preset.id).not.toContain('secret:');
    // Both variable fields are NAMES of variables the login really carries, never anything else.
    const carried = new Set(Object.keys({ ...login.env, ...login.claude?.env, ...login.codex?.env }));
    expect(carried.has(plan.keyVar), `${preset.id} keyVar`).toBe(true);
    expect(plan.keyVar, preset.id).toMatch(/^[A-Z][A-Z0-9_]*$/u);
    if (plan.baseUrlVar !== undefined) {
      expect(carried.has(plan.baseUrlVar), `${preset.id} baseUrlVar`).toBe(true);
      expect(plan.baseUrlVar, preset.id).toMatch(/^[A-Z][A-Z0-9_]*$/u);
    }
    if (plan.baseUrl !== undefined) expect(plan.baseUrl, preset.id).toMatch(/^https?:\/\/[^\s{}$]+$/u);
    expect(
      Object.keys(plan).every(key => ['wire', 'keyVar', 'baseUrlVar', 'baseUrl', 'defaultModel'].includes(key)),
    ).toBe(true);
  }
  // Every preset was judged one way or the other, and both outcomes were really exercised.
  expect(planned.length + refused.length).toBe(presets.length);
  expect(planned).toEqual(
    expect.arrayContaining(['anthropic-api-key', 'deepseek', 'openai-api-key', 'zai-glm', 'openrouter']),
  );
  expect(refused).toEqual(expect.arrayContaining(['amazon-bedrock', 'github-copilot-api-key', 'kiro-api-key']));
});

test('the providers the built-in agent exists for each get the plan their preset halves say', () => {
  const plan = (id: string): ProviderPlan => {
    const preset = presets.find(item => item.id === id);
    const outcome = planProvider(id, loginOf(preset as ProviderPreset) as never);
    if (!outcome.ok) throw new Error(`${id}: ${outcome.error}`);
    return outcome.value;
  };
  // A Claude half: the Anthropic wire, the half's own token variable and base-URL variable.
  expect(plan('deepseek')).toEqual({
    wire: 'anthropic-messages',
    keyVar: 'ANTHROPIC_AUTH_TOKEN',
    baseUrlVar: 'ANTHROPIC_BASE_URL',
  });
  expect(plan('minimax').keyVar).toBe('ANTHROPIC_API_KEY');
  expect(plan('anthropic-api-key')).toEqual({ wire: 'anthropic-messages', keyVar: 'ANTHROPIC_API_KEY' });
  // A Codex-only half: the Responses wire, the provider's own address and key variable.
  expect(plan('openai-api-key')).toMatchObject({
    wire: 'openai-responses',
    keyVar: 'OPENAI_API_KEY',
    baseUrl: 'https://api.openai.com/v1',
  });
  expect(plan('mistral')).toMatchObject({ wire: 'openai-responses', keyVar: 'MISTRAL_API_KEY' });
  expect(plan('azure-openai').baseUrl).toBe('https://sample.openai.azure.com/openai/v1');
});

test('a login with no API key, a cloud credential or another tool’s key is refused in one sentence naming the login', () => {
  for (const id of [
    'amazon-bedrock',
    'google-vertex',
    'microsoft-foundry-azure-cli',
    'github-copilot-api-key',
    'kiro-api-key',
    'ollama-codex',
  ]) {
    const outcome = planProvider(id, loginOf(presets.find(item => item.id === id) as ProviderPreset) as never);
    expect(outcome.ok, id).toBe(false);
    if (!outcome.ok) expect(outcome.error, id).toContain(`the login ${id}`);
  }
});

test('a Claude Pro/Max or ChatGPT sign-in is refused with its one sentence', () => {
  expect(planProvider('claude', { harness: 'claude', store: 'ferretry' })).toEqual(
    err(ANTHROPIC_SUBSCRIPTION_SENTENCE),
  );
  expect(planProvider('host', { harness: 'claude', store: 'host' })).toEqual(err(ANTHROPIC_SUBSCRIPTION_SENTENCE));
  expect(planProvider('chatgpt', { harness: 'codex', store: 'ferretry' })).toEqual(err(OPENAI_SUBSCRIPTION_SENTENCE));
  expect(ANTHROPIC_SUBSCRIPTION_SENTENCE).toBe(
    "Claude Pro and Max sign-ins only work in Claude Code (Anthropic's terms); pick an API key or another login.",
  );
});

test('a Claude half wins over a Codex half, and a placeholder that is not a plain host name refuses', () => {
  const both = presets.find(item => item.id === 'deepseek') as ProviderPreset;
  expect(planProvider('ds', loginOf(both) as never)).toMatchObject({ ok: true, value: { wire: 'anthropic-messages' } });
  const azure = presets.find(item => item.id === 'azure-openai') as ProviderPreset;
  const file = loginOf(azure) as unknown as { env?: Record<string, string> };
  const secretHost = { ...file, env: { ...file.env, AZURE_OPENAI_RESOURCE: '${secret:HOST}' } };
  const outcome = planProvider('az', secretHost as never);
  expect(outcome.ok).toBe(false);
});

test('a Codex provider with query parameters is refused: the built-in agent does not send them', () => {
  const login = {
    harness: 'codex',
    store: 'environment',
    env: { K: '${secret:K}' },
    codexProvider: {
      id: 'acme',
      baseUrl: 'https://x.example/v1',
      keyVariable: 'K',
      queryParams: { 'api-version': '2024' },
    },
  };
  expect(planProvider('az', login as never)).toEqual(
    err(
      'the login az adds query parameters to its provider address (acme), which the built-in agent does not send, so it cannot spend it',
    ),
  );
  const plain = { ...login, codexProvider: { ...login.codexProvider, queryParams: {} } };
  expect(planProvider('az', plain as never).ok).toBe(true);
  expect(ferretryHarnessKeys(login as never)).toEqual([]);
  // One of Codex's own providers carries no address the agent can reach.
  const own = {
    harness: 'codex',
    store: 'environment',
    env: { K: '${secret:K}' },
    codexProvider: { id: 'ollama', keyVariable: 'K' },
  };
  expect(planProvider('own', own as never)).toEqual(
    err('the login own uses ollama, a provider Codex configures itself, with no address the built-in agent can reach'),
  );
  expect(ferretryHarnessKeys(plain as never)).toEqual(['ferretry-free', 'ferretry-strict']);
});

// ── through the kinds and the real port ──────────────────────────────────────────────────────────

const REFERENCE = '${secret:DEEPSEEK_API_KEY}';
const files = new Map<string, LoginFile>([
  ['subscription', { harness: 'claude-code', store: 'ferretry' } as LoginFile],
  ['chatgpt', { harness: 'codex', store: 'ferretry' } as LoginFile],
  [
    'key',
    {
      harness: 'claude-code',
      store: 'environment',
      preset: 'anthropic-api-key',
      env: { ANTHROPIC_API_KEY: '${secret:API_KEY}' },
    } as LoginFile,
  ],
  [
    'ds',
    {
      harness: 'claude-code',
      store: 'environment',
      preset: 'deepseek',
      claude: { env: { ANTHROPIC_AUTH_TOKEN: REFERENCE, ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic' } },
      codex: { env: { DEEPSEEK_API_KEY: REFERENCE } },
    } as LoginFile,
  ],
  [
    'bedrock',
    {
      harness: 'claude-code',
      store: 'environment',
      preset: 'amazon-bedrock',
      cloudCredential: 'aws-profile:dev',
      env: { CLAUDE_CODE_USE_BEDROCK: '1' },
    } as LoginFile,
  ],
]);

const kinds = loginKinds({
  files: () => files,
  clock: { sleep: async () => undefined },
  view: async () => {
    throw new Error('must not read a view');
  },
  check: async () => {
    throw new Error('must not check');
  },
  launchStore: async () => ({ kind: 'none' }),
  shareCredential: async () => undefined,
  credentialProblem: async () => undefined,
  startSignIn: async () => {
    throw new Error('must not sign in');
  },
  signInStatus: async () => {
    throw new Error('must not sign in');
  },
});

test('the key, proxy and endpoint kinds list both built-in agent keys; the sign-in kinds do not', () => {
  for (const kind of ['api-key', 'proxy', 'endpoint'] as const) {
    expect(kinds[kind].harnesses).toEqual(expect.arrayContaining(['ferretry-free', 'ferretry-strict']));
  }
  expect(kinds.anthropic.harnesses).toEqual(['claude-code']);
  expect(kinds.openai.harnesses).toEqual(['codex']);
});

test('the built-in agent gets the merged references other tools get, and a subscription is refused by kind', async () => {
  for (const harness of ['ferretry-free', 'ferretry-strict']) {
    expect(await kinds['api-key'].env('key', harness)).toEqual({ ANTHROPIC_API_KEY: '${secret:API_KEY}' });
    expect(await kinds.endpoint.env('ds', harness)).toEqual({
      ANTHROPIC_AUTH_TOKEN: REFERENCE,
      ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
      DEEPSEEK_API_KEY: REFERENCE,
    });
    await expect(kinds.anthropic.env('subscription', harness)).rejects.toThrow(ANTHROPIC_SUBSCRIPTION_SENTENCE);
    await expect(kinds.openai.env('chatgpt', harness)).rejects.toThrow(OPENAI_SUBSCRIPTION_SENTENCE);
    const launch = await kinds.anthropic.launchEnvironment?.('subscription', harness);
    expect(launch).toEqual(err(ANTHROPIC_SUBSCRIPTION_SENTENCE));
  }
});

const Probe = definePort<{ kind(): LoginKind }>('provider-plan-probe');
const owner = implementDaemon(
  definePlugin({
    id: 'ferrets',
    title: 'Login owner',
    version: '5.0.0',
    api: 5,
    core: true,
    kinds: [],
    provides: { probe: Probe },
    hooks: { offers: [{ hook: Logins }] },
  }),
  { build: ctx => ({ provides: { probe: { kind: () => ctx.hooks.providers(Logins).get('endpoint') as LoginKind } } }) },
);

test('the real Logins port plans a login, refuses a sign-in and a cloud login, and gates the launch the same way', async () => {
  const host = await testHost({
    plugins: [owner, daemon],
    fakes: { gate: new FakeGate(), vault: emptyVault() },
    config: { logins: Object.fromEntries(files) },
  });
  try {
    const api = host.provided(LoginsPort);
    expect(await api.providerPlan('ds')).toEqual({
      ok: true,
      value: { wire: 'anthropic-messages', keyVar: 'ANTHROPIC_AUTH_TOKEN', baseUrlVar: 'ANTHROPIC_BASE_URL' },
    });
    expect(await api.providerPlan('subscription')).toEqual(err(ANTHROPIC_SUBSCRIPTION_SENTENCE));
    expect(await api.providerPlan('chatgpt')).toEqual(err(OPENAI_SUBSCRIPTION_SENTENCE));
    expect((await api.providerPlan('bedrock')).ok).toBe(false);
    expect((await api.providerPlan('nobody')).ok).toBe(false);
    for (const harness of ['ferretry-free', 'ferretry-strict']) {
      expect(await api.launchRefusal('ds', harness)).toBeUndefined();
      expect(await api.launchRefusal('key', harness)).toBeUndefined();
      expect(await api.launchRefusal('subscription', harness)).toBe(ANTHROPIC_SUBSCRIPTION_SENTENCE);
      expect(await api.launchRefusal('chatgpt', harness)).toBe(OPENAI_SUBSCRIPTION_SENTENCE);
      expect(await api.launchRefusal('bedrock', harness)).toContain('the login bedrock');
      expect(await api.launchRefusal('nobody', harness)).toBeDefined();
    }
    // A login is listed for the built-in agent only when it can be planned.
    const listed = new Map<string, readonly string[]>(
      (await api.list()).logins.map(login => [login.id, login.harnesses]),
    );
    expect(listed.get('ds')).toEqual(expect.arrayContaining(['ferretry-free', 'ferretry-strict']));
    expect(listed.get('key')).toEqual(expect.arrayContaining(['ferretry-free', 'ferretry-strict']));
    for (const id of ['bedrock', 'subscription', 'chatgpt']) expect(listed.get(id)).not.toContain('ferretry-free');
    // OFFERED newly: a maker's own key goes to the maker's agent only; an open maker's key to every agent it drives. `harnesses` is unchanged.
    const offered = new Map<string, readonly string[] | undefined>(
      (await api.list()).logins.map(login => [login.id, login.offeredFor]),
    );
    expect(offered.get('key')).toEqual(['claude-code']);
    // DeepSeek's preset has no opencode half, so OpenCode is not offered for it; every other agent it drives still is.
    expect(offered.get('ds')).toEqual(expect.arrayContaining(['claude-code', 'codex', 'ferretry-free']));
    expect(offered.get('ds')).not.toContain('opencode');
    expect(listed.get('key')).toEqual(expect.arrayContaining(['claude-code', 'ferretry-free', 'ferretry-strict']));
    await expect(kinds.endpoint.env('bedrock', 'ferretry-free')).rejects.toThrow('cannot be spent by ferretry-free');
    // Everything else is as it was: Claude Code on its own sign-in still starts.
    expect(await api.launchRefusal('subscription', 'claude-code')).toBeUndefined();
  } finally {
    await host.stop();
  }
});

test('the fake port answers the same shape', async () => {
  const fake = fakeLogins();
  expect((await fake.providerPlan('x')).ok).toBe(false);
  fake.setProviderPlan('x', { ok: true, value: { wire: 'openai-chat', keyVar: 'K' } });
  expect(await fake.providerPlan('x')).toEqual({ ok: true, value: { wire: 'openai-chat', keyVar: 'K' } });
});
