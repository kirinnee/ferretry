import { definePort } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { Logins, type LoginKind } from '@ferretry/core-ferrets/contract';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { expect, test } from 'bun:test';
import type { LoginFile } from '../../contract/index.ts';
import { LoginsPort } from '../../contract/index.ts';
import { sampleLogin } from '../../contract/testing/index.ts';
import daemon from '../../daemon/index.ts';
import { loginKinds } from '../../daemon/lib/kinds.ts';
import { builtInPresets } from '../../daemon/lib/presets/catalog.ts';
import { presetView } from '../../daemon/lib/provider-probe/presets.ts';
import { credentialHarnessKeys } from '../../daemon/lib/shared/halves.ts';
import { KEY_TOOLS } from '../../daemon/lib/shared/key-tools.ts';
import { emptyVault } from '../support/fake-vault.ts';

/**
 * dsh SPENDS THE DEEPSEEK KEY, ALONGSIDE THE TOOLS THAT ALREADY DO. DeepSeek is a SHARED provider key (Claude Code, Codex and
 * OpenCode spend it too), so dsh is one more harness of the same login — nothing is taken from anyone — and dsh is handed that
 * ONE variable and nothing else of the login (not the Anthropic endpoint, not another provider's key).
 */

const REFERENCE = '${secret:DEEPSEEK_API_KEY}';
const files = new Map<string, LoginFile>([
  [
    'ds',
    {
      harness: 'claude-code',
      store: 'environment',
      preset: 'deepseek',
      claude: {
        env: { ANTHROPIC_AUTH_TOKEN: REFERENCE, ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic' },
      },
      codex: { env: { DEEPSEEK_API_KEY: REFERENCE } },
    } as LoginFile,
  ],
  [
    'ds-claude-only',
    {
      harness: 'claude-code',
      store: 'environment',
      preset: 'deepseek',
      claude: {
        env: { ANTHROPIC_AUTH_TOKEN: '${secret:MY_DEEPSEEK}', ANTHROPIC_BASE_URL: 'https://api.deepseek.com' },
      },
    } as LoginFile,
  ],
  [
    'ds-elsewhere',
    {
      harness: 'claude-code',
      store: 'environment',
      preset: 'deepseek',
      claude: { env: { ANTHROPIC_AUTH_TOKEN: '${secret:MY_DEEPSEEK}', ANTHROPIC_BASE_URL: 'https://x' } },
    } as LoginFile,
  ],
  [
    'ds-shared',
    {
      harness: 'codex',
      store: 'environment',
      env: { DEEPSEEK_API_KEY: '${secret:SHARED_DS}', OTHER_PROVIDER_API_KEY: '${secret:OTHER}' },
    } as LoginFile,
  ],
  [
    'anthropic-key',
    {
      harness: 'claude-code',
      store: 'environment',
      preset: 'anthropic-api-key',
      env: { ANTHROPIC_API_KEY: '${secret:API_KEY}' },
    } as LoginFile,
  ],
  [
    'copilot',
    {
      harness: 'codex',
      store: 'environment',
      preset: 'github-copilot-api-key',
      env: { COPILOT_GITHUB_TOKEN: '${secret:COPILOT_GITHUB_TOKEN}', DEEPSEEK_API_KEY: REFERENCE },
    } as LoginFile,
  ],
  ['subscription', { harness: 'claude-code', store: 'ferretry' } as LoginFile],
  [
    // A DeepSeek login with other tools' keys written beside it: the declared preset still says whose it is.
    'ds-extras',
    {
      harness: 'claude-code',
      store: 'environment',
      preset: 'deepseek',
      env: {
        ANTHROPIC_AUTH_TOKEN: REFERENCE,
        DEEPSEEK_API_KEY: REFERENCE,
        KIRO_API_KEY: '${secret:KIRO_API_KEY}',
        COPILOT_GITHUB_TOKEN: '${secret:COPILOT_GITHUB_TOKEN}',
      },
    } as LoginFile,
  ],
  [
    // Another provider's login that also carries a DeepSeek key: its preset says it is not DeepSeek's.
    'other-plus-ds',
    {
      harness: 'claude-code',
      store: 'environment',
      preset: 'anthropic-api-key',
      env: { ANTHROPIC_API_KEY: '${secret:API_KEY}', DEEPSEEK_API_KEY: REFERENCE },
    } as LoginFile,
  ],
]);
const kinds = loginKinds({
  files: () => files,
  clock: { sleep: async () => undefined },
  view: async id => sampleLogin(id),
  check: async id => sampleLogin(id),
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
const keysOf = (name: string): readonly string[] => {
  const file = files.get(name) as LoginFile & { harness: string };
  return credentialHarnessKeys({ ...file, harness: file.harness === 'codex' ? 'codex' : 'claude' } as never);
};

test('a DeepSeek login is spent by dsh AND by every tool that spent it before, none taken away', () => {
  expect(keysOf('ds')).toEqual(['claude-code', 'codex', 'opencode', 'dsh']);
  expect(keysOf('ds-claude-only')).toEqual(['claude-code', 'opencode', 'dsh']);
  expect(keysOf('ds-shared')).toEqual(['codex', 'opencode', 'dsh']);
});

test('the declared preset decides: other tools’ keys beside a DeepSeek login never take it over, and a DeepSeek key beside another preset never makes it dsh’s', async () => {
  expect(keysOf('ds-extras')).toEqual(['claude-code', 'opencode', 'dsh']);
  expect(keysOf('other-plus-ds')).toEqual(['claude-code', 'opencode']);
  // dsh gets the DeepSeek key and neither Kiro’s key nor the Copilot token the same file carries.
  expect(await kinds.endpoint.env('ds-extras', 'dsh')).toEqual({ DEEPSEEK_API_KEY: REFERENCE });
  await expect(kinds['api-key'].env('other-plus-ds', 'dsh')).rejects.toThrow('cannot be spent by dsh');
});

test('a DeepSeek-preset login that carries no DeepSeek key at all is not dsh’s', () => {
  const bare = {
    harness: 'claude',
    store: 'environment',
    preset: 'deepseek',
    claude: { env: { ANTHROPIC_BASE_URL: 'https://x' } },
  };
  expect(credentialHarnessKeys(bare as never)).toEqual(['claude-code', 'opencode']);
});

test('a login that is not DeepSeek’s is never offered to dsh, and Copilot’s and sign-in logins keep what they had', () => {
  expect(keysOf('anthropic-key')).toEqual(['claude-code', 'opencode']);
  expect(keysOf('copilot')).toEqual(['copilot']);
  expect(keysOf('subscription')).toEqual(['claude-code']);
  expect(credentialHarnessKeys({ harness: 'claude', store: 'environment' })).toEqual(['claude-code', 'opencode']);
});

test('dsh is handed the one DeepSeek variable and nothing else of the login', async () => {
  expect(kinds.endpoint.harnesses).toContain('dsh');
  expect(kinds['api-key'].harnesses).toContain('dsh');
  expect(await kinds.endpoint.env('ds', 'dsh')).toEqual({ DEEPSEEK_API_KEY: REFERENCE });
  // A login written for Claude Code's endpoint alone: dsh is given the same secret under dsh's own name.
  expect(await kinds.endpoint.env('ds-claude-only', 'dsh')).toEqual({ DEEPSEEK_API_KEY: '${secret:MY_DEEPSEEK}' });
  // The same login at another address is refused with one sentence.
  await expect(kinds.endpoint.env('ds-elsewhere', 'dsh')).rejects.toThrow("dsh uses DeepSeek's own address");
  // Another provider's key written beside it never rides along.
  expect(await kinds.endpoint.env('ds-shared', 'dsh')).toEqual({ DEEPSEEK_API_KEY: '${secret:SHARED_DS}' });
});

test('OpenCode, Claude Code and Codex still get what they always got from the same login', async () => {
  expect(await kinds.endpoint.env('ds', 'opencode')).toMatchObject({ DEEPSEEK_API_KEY: REFERENCE });
  expect(await kinds.endpoint.env('ds', 'claude-code')).toEqual({
    ANTHROPIC_AUTH_TOKEN: REFERENCE,
    ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
  });
  expect(await kinds.endpoint.env('ds', 'codex')).toEqual({ DEEPSEEK_API_KEY: REFERENCE });
});

test('a login dsh cannot spend is refused in one plain sentence, before anything is read', async () => {
  await expect(kinds['api-key'].env('anthropic-key', 'dsh')).rejects.toThrow(
    'Login anthropic-key cannot be spent by dsh',
  );
  await expect(kinds['api-key'].env('copilot', 'dsh')).rejects.toThrow('Login copilot cannot be spent by dsh');
});

test('the table names the variable the DeepSeek preset really carries, and the preset view lists dsh beside Claude Code, Codex and OpenCode only', () => {
  const preset = builtInPresets().find(item => item.id === 'deepseek');
  expect(preset).toBeDefined();
  const [tool] = KEY_TOOLS;
  expect(tool?.tool).toBe('dsh');
  expect(JSON.stringify(preset?.halves.codex?.env[tool?.variable ?? ''])).toContain(tool?.variable ?? 'missing');
  const halves = (id: string) =>
    presetView(builtInPresets().find(item => item.id === id)!).halves.map(half => half.harness);
  expect(halves('deepseek')).toEqual(['claude-code', 'codex', 'dsh', 'opencode']);
  expect(halves('anthropic-api-key')).not.toContain('dsh');
});

const Probe = definePort<{ kind(): LoginKind }>('dsh-login-probe');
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

test('the real Logins port lets dsh start on a DeepSeek login, refuses it on others, and keeps OpenCode advertised for the same login', async () => {
  const host = await testHost({
    plugins: [owner, daemon],
    fakes: { gate: new FakeGate(), vault: emptyVault() },
    config: {
      logins: {
        ds: files.get('ds'),
        'anthropic-key': files.get('anthropic-key'),
        copilot: files.get('copilot'),
      },
    },
  });
  try {
    const api = host.provided(LoginsPort);
    const kind = host.provided(Probe).kind();
    expect(await api.launchRefusal('ds', 'dsh')).toBeUndefined();
    expect(await api.launchRefusal('ds', 'opencode')).toBeUndefined();
    expect(await api.launchRefusal('ds', 'claude-code')).toBeUndefined();
    expect(await api.launchRefusal('anthropic-key', 'dsh')).toBe('Login anthropic-key cannot be spent by dsh');
    expect(await api.launchRefusal('copilot', 'dsh')).toBe('Login copilot cannot be spent by dsh');
    expect(await api.launchRefusal('nobody', 'dsh')).toBe('Login nobody cannot be spent by dsh');
    expect(await kind.env('ds', 'dsh')).toEqual({ DEEPSEEK_API_KEY: REFERENCE });
    const listed = (await api.list()).logins.find(login => login.id === 'ds');
    expect(listed?.harnesses).toEqual(
      expect.arrayContaining(['claude-code', 'codex', 'opencode', 'ferretry-free', 'ferretry-strict', 'dsh']),
    );
  } finally {
    await host.stop();
  }
});
