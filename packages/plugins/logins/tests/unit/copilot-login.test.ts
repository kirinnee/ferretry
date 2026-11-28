import { definePort } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { Logins, type LoginKind } from '@ferretry/core-ferrets/contract';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { LoginsPort } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { emptyVault } from '../support/fake-vault.ts';
import { expect, test } from 'bun:test';
import type { LoginFile } from '../../contract/index.ts';
import { sampleLogin } from '../../contract/testing/index.ts';
import { loginKinds } from '../../daemon/lib/kinds.ts';
import { credentialHarnessKeys } from '../../daemon/lib/shared/halves.ts';
import { builtInPresets } from '../../daemon/lib/presets/catalog.ts';

const files = new Map<string, LoginFile>([
  [
    'token',
    {
      harness: 'codex',
      store: 'environment',
      preset: 'github-copilot-api-key',
      env: { COPILOT_GITHUB_TOKEN: '${secret:COPILOT_GITHUB_TOKEN}' },
    } as LoginFile,
  ],
  [
    'deepseek',
    {
      harness: 'claude-code',
      store: 'environment',
      preset: 'deepseek',
      codex: { env: { DEEPSEEK_API_KEY: '${secret:DEEPSEEK_API_KEY}' } },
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

test('the GitHub Copilot token preset ships, names its catalog, and holds only a secret reference', () => {
  const preset = builtInPresets().find(item => item.id === 'github-copilot-api-key');
  expect(preset?.catalog).toBe('github-copilot');
  expect(JSON.stringify(preset)).toContain('COPILOT_GITHUB_TOKEN');
  expect(JSON.stringify(preset)).not.toMatch(/ghp_[A-Za-z0-9]|github_pat_[A-Za-z0-9]{10}/u);
});

test('a Copilot token login is spent by Copilot alone, and a DeepSeek key is never offered to Copilot', async () => {
  expect(kinds['api-key'].harnesses).toContain('copilot');
  expect(credentialHarnessKeys({ ...files.get('token'), harness: 'codex' } as never)).toEqual(['copilot']);
  expect(credentialHarnessKeys({ harness: 'claude', store: 'environment', claude: { env: {} } })).not.toContain(
    'copilot',
  );
  expect(await kinds['api-key'].env('token', 'copilot')).toEqual({
    COPILOT_GITHUB_TOKEN: '${secret:COPILOT_GITHUB_TOKEN}',
  });
});

const Probe = definePort<{ kind(): LoginKind }>('copilot-login-probe');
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
  { build: ctx => ({ provides: { probe: { kind: () => ctx.hooks.providers(Logins).get('api-key') as LoginKind } } }) },
);

test('the real Logins port refuses token launches and environments for every non-Copilot harness, in both directions', async () => {
  const host = await testHost({
    plugins: [owner, daemon],
    fakes: { gate: new FakeGate(), vault: emptyVault() },
    config: {
      logins: {
        token: files.get('token'),
        openai: { harness: 'codex', store: 'ferretry' },
        codexkey: {
          harness: 'codex',
          store: 'environment',
          preset: 'openai-api-key',
          env: { OPENAI_API_KEY: '${secret:OPENAI_API_KEY}' },
        },
        half: {
          harness: 'codex',
          store: 'environment',
          preset: 'github-copilot-api-key',
          codex: { env: { COPILOT_GITHUB_TOKEN: '${secret:COPILOT_GITHUB_TOKEN}' } },
        },
      },
    },
  });
  try {
    const api = host.provided(LoginsPort);
    const kind = host.provided(Probe).kind();
    for (const login of ['token', 'half']) {
      for (const harness of ['codex', 'claude-code', 'opencode']) {
        const refusal = await api.launchRefusal(login, harness);
        const environment = await kind.env(login, harness).catch(error => (error as Error).message);
        const sentence = `Login ${login} cannot be spent by ${harness}`;
        expect({ refusal, environment }).toEqual({ refusal: sentence, environment: sentence });
      }
      expect(await api.launchRefusal(login, 'copilot')).toBeUndefined();
      expect(await kind.env(login, 'copilot')).toEqual({ COPILOT_GITHUB_TOKEN: '${secret:COPILOT_GITHUB_TOKEN}' });
    }
    for (const login of ['openai', 'codexkey']) {
      expect(await api.launchRefusal(login, 'copilot')).toContain('cannot be spent');
    }
    await expect(kind.env('codexkey', 'copilot')).rejects.toThrow('cannot be spent');
    expect(await kind.env('codexkey', 'codex')).toEqual({ OPENAI_API_KEY: '${secret:OPENAI_API_KEY}' });
  } finally {
    await host.stop();
  }
});
