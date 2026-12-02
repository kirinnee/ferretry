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

const COPILOT = '${secret:COPILOT_GITHUB_TOKEN}';

test('a preset login with two tools’ keys is owned by its preset whichever variable is written first', () => {
  const both = ['KIRO_API_KEY', 'COPILOT_GITHUB_TOKEN'];
  // Two tools' keys name no one tool by themselves, in either order.
  expect(variableSpender(both)).toBeUndefined();
  expect(variableSpender(both.toReversed())).toBeUndefined();
  const env = (...names: string[]) => Object.fromEntries(names.map(name => [name, KEY]));
  const login = (shape: Record<string, unknown>, preset = 'github-copilot-api-key') =>
    ({ harness: 'codex', store: 'environment', preset, ...shape }) as never;
  for (const shape of [
    { env: env(...both) },
    { env: env(...both.toReversed()) },
    { env: env('KIRO_API_KEY'), codex: { env: env('COPILOT_GITHUB_TOKEN') } },
    { env: env('COPILOT_GITHUB_TOKEN'), codex: { env: env('KIRO_API_KEY') } },
    { claude: { env: env('KIRO_API_KEY') }, codex: { env: env('COPILOT_GITHUB_TOKEN') } },
    { claude: { env: env('COPILOT_GITHUB_TOKEN') }, codex: { env: env('KIRO_API_KEY') } },
  ]) {
    expect(credentialHarnessKeys(login(shape))).toEqual(['copilot']);
    expect(credentialHarnessKeys(login(shape, 'kiro-api-key'))).toEqual(['kiro']);
  }
});

test('each harness is given only its own tool’s credential variable', async () => {
  const host = await testHost({
    plugins: [owner, daemon],
    fakes: { gate: new FakeGate(), vault: emptyVault() },
    config: {
      logins: {
        // A Copilot login that also carries a supplemental Kiro key, in either order, and one split over the halves.
        'copilot-first': {
          harness: 'codex',
          store: 'environment',
          preset: 'github-copilot-api-key',
          env: { COPILOT_GITHUB_TOKEN: COPILOT, KIRO_API_KEY: KEY },
        },
        'kiro-first': {
          harness: 'codex',
          store: 'environment',
          preset: 'github-copilot-api-key',
          env: { KIRO_API_KEY: KEY, COPILOT_GITHUB_TOKEN: COPILOT },
        },
        // A Kiro login carrying a supplemental Copilot token.
        'kiro-with-copilot': {
          harness: 'codex',
          store: 'environment',
          preset: 'kiro-api-key',
          env: { KIRO_API_KEY: KEY, COPILOT_GITHUB_TOKEN: COPILOT },
        },
      },
    },
  });
  try {
    const api = host.provided(LoginsPort);
    const kind = host.provided(Probe).kind();
    for (const login of ['copilot-first', 'kiro-first'] as never[]) {
      expect((await api.get(login))?.harnesses).toEqual(['copilot']);
      expect(await api.launchRefusal(login, 'copilot')).toBeUndefined();
      expect(await api.launchRefusal(login, 'kiro')).toBe(`Login ${login} cannot be spent by kiro`);
      // Copilot's child gets its own token and no trace of Kiro's key.
      expect(await kind.env(login, 'copilot')).toEqual({ COPILOT_GITHUB_TOKEN: COPILOT });
      await expect(kind.env(login, 'kiro')).rejects.toThrow('cannot be spent by kiro');
    }
    // The same two keys the other way round: the Kiro preset owns the login, and Kiro is handed its own key and not Copilot's token.
    expect((await api.get('kiro-with-copilot' as never))?.harnesses).toEqual(['kiro']);
    expect(await api.launchRefusal('kiro-with-copilot', 'kiro')).toBeUndefined();
    expect(await kind.env('kiro-with-copilot', 'kiro')).toEqual({ KIRO_API_KEY: KEY });
    await expect(kind.env('kiro-with-copilot', 'copilot')).rejects.toThrow('cannot be spent by copilot');
  } finally {
    await host.stop();
  }
});
