import { definePort } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { Logins, type LoginKind } from '@ferretry/core-ferrets/contract';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { expect, test } from 'bun:test';
import { LoginsPort, type LoginFile } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { builtInPresets } from '../../daemon/lib/presets/catalog.ts';
import { credentialHarnessKeys, variableSpender } from '../../daemon/lib/shared/halves.ts';
import { emptyVault } from '../support/fake-vault.ts';

const KEY = '${secret:KIRO_API_KEY}';
const kiroKey = (): LoginFile =>
  ({ harness: 'codex', store: 'environment', preset: 'kiro-api-key', env: { KIRO_API_KEY: KEY } }) as LoginFile;

test('the Kiro API-key preset ships, names its catalog, and holds only a secret reference', () => {
  const preset = builtInPresets().find(item => item.id === 'kiro-api-key');
  expect(preset?.catalog).toBe('kiro');
  expect(preset?.env.KIRO_API_KEY?.secretName).toBe('KIRO_API_KEY');
  expect(JSON.stringify(preset)).not.toMatch(/\bkiro-[A-Za-z0-9]{20}/u);
});

test('a variable names its one spending tool, and a prototype name names none', () => {
  expect(variableSpender(['KIRO_API_KEY'])).toBe('kiro');
  expect(variableSpender(['X', 'COPILOT_GITHUB_TOKEN'])).toBe('copilot');
  expect(variableSpender(['constructor', 'OPENAI_API_KEY'])).toBeUndefined();
  expect(credentialHarnessKeys(kiroKey() as never)).toEqual(['kiro']);
  // A login that is not an environment login is never a tool's key login, whatever its stray variables.
  expect(credentialHarnessKeys({ harness: 'codex', store: 'ferretry', env: { KIRO_API_KEY: KEY } } as never)).toEqual([
    'codex',
  ]);
});

const Probe = definePort<{ kind(): LoginKind }>('kiro-login-probe');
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

test('a Kiro key login is spent by Kiro alone, and a Copilot token or an OpenAI key is never Kiro’s', async () => {
  const host = await testHost({
    plugins: [owner, daemon],
    fakes: { gate: new FakeGate(), vault: emptyVault() },
    config: {
      logins: {
        key: kiroKey(),
        half: {
          harness: 'codex',
          store: 'environment',
          preset: 'kiro-api-key',
          codex: { env: { KIRO_API_KEY: KEY } },
        },
        copilot: {
          harness: 'codex',
          store: 'environment',
          preset: 'github-copilot-api-key',
          env: { COPILOT_GITHUB_TOKEN: '${secret:COPILOT_GITHUB_TOKEN}' },
        },
        openai: { harness: 'codex', store: 'ferretry' },
        codexkey: {
          harness: 'codex',
          store: 'environment',
          preset: 'openai-api-key',
          env: { OPENAI_API_KEY: '${secret:OPENAI_API_KEY}' },
        },
      },
    },
  });
  try {
    const api = host.provided(LoginsPort);
    const kind = host.provided(Probe).kind();
    expect(kind.harnesses).toContain('kiro');
    for (const login of ['key', 'half']) {
      for (const harness of ['codex', 'claude-code', 'opencode', 'copilot']) {
        const sentence = `Login ${login} cannot be spent by ${harness}`;
        expect(await api.launchRefusal(login, harness)).toBe(sentence);
        expect(await kind.env(login, harness).catch(error => (error as Error).message)).toBe(sentence);
      }
      expect(await api.launchRefusal(login, 'kiro')).toBeUndefined();
      // Only the reference leaves Logins: the value is opened later, into the child, by the Vault.
      expect(await kind.env(login, 'kiro')).toEqual({ KIRO_API_KEY: KEY });
    }
    for (const login of ['copilot', 'openai', 'codexkey']) {
      expect(await api.launchRefusal(login, 'kiro')).toContain('cannot be spent');
    }
    for (const login of ['copilot', 'codexkey'])
      await expect(kind.env(login, 'kiro')).rejects.toThrow('cannot be spent');
    expect(await api.launchRefusal('missing', 'kiro')).toContain('cannot be spent');
  } finally {
    await host.stop();
  }
});
