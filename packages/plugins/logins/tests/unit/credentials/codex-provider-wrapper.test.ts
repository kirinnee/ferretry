/**
 * The wrapper and a ferret's start read ONE answer: for every shipped preset (every way a login can be made from it) and for logins
 * written by hand, with and without halves, the provider flags the runtime's wrapper starts Codex with
 * (`credentialLaunchArguments` over the credential) equal what a ferret takes from the login's template (`codexLoginProvider`),
 * flag for flag. Made-up values only.
 */
import { describe, expect, test } from 'bun:test';
import { codexLoginProvider, type EnvironmentLoginTemplate } from '../../../contract/index.ts';
import { credentialLaunchArguments, resolveCredentialStore } from '../../../daemon/lib/credentials/credentials.ts';
import { credentialFromPreset, type PresetLoginInput } from '../../../daemon/lib/presets/login.ts';
import { builtInPresets } from '../../../daemon/lib/presets/catalog.ts';
import type { Credential } from '../../../daemon/lib/shared/credential.ts';

/** The credential as the template Logins publishes it: the same fields, nothing else of the file. */
const templateOf = (credential: Credential): EnvironmentLoginTemplate =>
  ({
    kind: 'templates',
    id: 'login-a',
    harness: credential.harness,
    ...(credential.env === undefined ? {} : { env: credential.env }),
    ...(credential.codexProvider === undefined ? {} : { codexProvider: credential.codexProvider }),
    ...(credential.claude === undefined ? {} : { claude: credential.claude }),
    ...(credential.codex === undefined ? {} : { codex: credential.codex }),
    ...(credential.copilot === undefined ? {} : { copilot: credential.copilot }),
    ...(credential.opencode === undefined ? {} : { opencode: credential.opencode }),
  }) as EnvironmentLoginTemplate;

/** What the wrapper has, and what a ferret has, for one credential: equal, or both nothing, or the same problem. */
function same(credential: Credential): void {
  const wrapper = resolveCredentialStore('login-a', credential, undefined, 'codex');
  const ferret = codexLoginProvider(templateOf(credential));
  if (wrapper.store !== 'environment') throw new Error('an environment login resolves as one');
  if (wrapper.problem !== undefined) {
    expect(ferret).toEqual({ kind: 'problem', problem: wrapper.problem });
    return;
  }
  const flags = credentialLaunchArguments(wrapper, false);
  if (ferret === undefined) {
    expect(flags).toEqual([]);
    return;
  }
  expect(ferret.kind).toBe('provider');
  if (ferret.kind !== 'provider') return;
  expect([...ferret.args, ...ferret.modelArgs]).toEqual([...flags]);
  // The key is never a flag: only the variable that holds it is named.
  expect(JSON.stringify(flags)).not.toContain('${secret:');
}

describe('the wrapper’s provider flags are the ferret’s, to the byte', () => {
  const withCodex = builtInPresets().filter(
    preset =>
      preset.unavailable === undefined && (preset.halves.codex !== undefined || preset.codexProvider !== undefined),
  );

  test('there are shipped presets with a Codex part to look at', () => {
    expect(withCodex.length).toBeGreaterThan(3);
  });

  for (const preset of withCodex) {
    test(`preset ${preset.id}: every way a login is made from it`, () => {
      const variables = new Set<string>();
      for (const half of Object.values(preset.halves))
        for (const name of Object.keys(half?.env ?? {})) variables.add(name);
      for (const name of Object.keys(preset.copilot?.env ?? {})) variables.add(name);
      for (const name of Object.keys(preset.opencode?.env ?? {})) variables.add(name);
      const env = Object.fromEntries([...variables].map(name => [name, 'example']));
      const inputs: PresetLoginInput[] = [
        { env },
        { env, halves: ['codex'] },
        { env, halves: ['claude', 'codex'] },
        { env, halves: ['claude'] },
        { env, halves: ['claude'], copilot: 'with' },
        { env, halves: ['codex'], opencode: 'with' },
        { env, harness: 'codex' },
      ];
      for (const input of inputs) same(credentialFromPreset(preset, input));
    });
  }

  test('a login written by hand: one Codex login, halves with a Codex half, halves without one, a login of Claude', () => {
    const provider = {
      id: 'golden',
      name: 'Golden',
      baseUrl: 'https://{HOST}.example.test/v1',
      keyVariable: 'KEY_VAR',
      model: 'm1',
    };
    const env = { KEY_VAR: '${secret:K}', HOST: 'llm' };
    const logins: Credential[] = [
      { harness: 'codex', store: 'environment', env, codexProvider: provider },
      { harness: 'codex', store: 'environment', env },
      { harness: 'claude', store: 'environment', env, codexProvider: provider },
      {
        harness: 'claude',
        store: 'environment',
        env: { HOST: 'llm' },
        claude: { env: {} },
        codex: { env: { KEY_VAR: '${secret:K}' }, codexProvider: provider },
      },
      { harness: 'claude', store: 'environment', env, claude: { env: {} } },
      { harness: 'codex', store: 'environment', env, codexProvider: provider, copilot: { env: {} } },
      { harness: 'codex', store: 'environment', env: {}, codexProvider: provider },
    ] as unknown as Credential[];
    for (const login of logins) same(login);
  });
});
