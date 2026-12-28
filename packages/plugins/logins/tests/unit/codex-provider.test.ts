/**
 * The launch flags of a Codex login with its own provider and key, built in ONE pure file of the Logins contract
 * (`contract/codex-provider.ts`): the wrapper and a ferret's start read the same answer. Made-up providers and keys only.
 */
import { describe, expect, test } from 'bun:test';
import { codexLoginProvider, codexProviderArgs, codexProviderModelArgs } from '../../contract/index.ts';
import type { EnvironmentLoginTemplate } from '../../contract/index.ts';

const PROVIDER = {
  id: 'golden',
  name: 'Golden',
  baseUrl: 'https://llm.example.test/v1',
  keyVariable: 'PROVIDER_API_KEY',
  model: 'golden-model',
};
const ENV = { PROVIDER_API_KEY: '${secret:GOLDEN_KEY}' };
const template = (more: Record<string, unknown>): EnvironmentLoginTemplate =>
  ({ kind: 'templates', id: 'login-a', harness: 'codex', ...more }) as EnvironmentLoginTemplate;

describe('the flags of a provider', () => {
  test('are the ones the wrapper has always been given, to the byte, and name the key variable only', () => {
    const built = codexProviderArgs(PROVIDER, ENV);
    expect(built).toEqual({
      args: [
        '-c',
        'model_providers.golden.name="Golden"',
        '-c',
        'model_providers.golden.base_url="https://llm.example.test/v1"',
        '-c',
        'model_providers.golden.env_key="PROVIDER_API_KEY"',
        '-c',
        'model_providers.golden.wire_api="responses"',
        '-c',
        'model_provider="golden"',
      ],
    });
    expect(JSON.stringify(built)).not.toContain('GOLDEN_KEY');
    expect(codexProviderModelArgs('golden-model')).toEqual(['-c', 'model="golden-model"']);
  });

  test('a base URL whose {VARIABLE} is not set plainly is a problem in the provider’s own words, not flags', () => {
    const built = codexProviderArgs(
      { ...PROVIDER, baseUrl: 'https://{RESOURCE}.example.test/v1' },
      { RESOURCE: 'not a host' },
    );
    expect(built).toEqual({
      problem: "its Codex provider's base URL needs RESOURCE set to a plain host name in the login's variables",
    });
  });
});

describe('the provider a login’s template gives Codex', () => {
  test('a login of Codex with its own provider: its flags, and its model apart', () => {
    const found = codexLoginProvider(template({ env: ENV, codexProvider: PROVIDER }));
    expect(found?.kind).toBe('provider');
    expect(found?.kind === 'provider' && found.id).toBe('golden');
    expect(found?.kind === 'provider' && found.modelArgs).toEqual(['-c', 'model="golden-model"']);
  });

  test('a login with halves takes its Codex half (the shared variables under its own), and none without one', () => {
    const halved = template({
      harness: 'claude',
      env: { SHARED_HOST: 'llm' },
      claude: { env: {} },
      codex: {
        env: ENV,
        codexProvider: { ...PROVIDER, baseUrl: 'https://{SHARED_HOST}.example.test/v1' },
      },
    });
    const found = codexLoginProvider(halved);
    expect(found?.kind === 'provider' && found.args).toContain(
      'model_providers.golden.base_url="https://llm.example.test/v1"',
    );
    expect(
      codexLoginProvider(template({ harness: 'claude', claude: { env: {} }, codexProvider: PROVIDER })),
    ).toBeUndefined();
  });

  test('a login of another tool, one without a provider, a withheld template and no template give none', () => {
    expect(codexLoginProvider(template({ harness: 'claude', env: ENV, codexProvider: PROVIDER }))).toBeUndefined();
    expect(codexLoginProvider(template({ env: ENV }))).toBeUndefined();
    expect(
      codexLoginProvider({ kind: 'withheld', id: 'login-a', harness: 'codex', variables: ['PROVIDER_API_KEY'] }),
    ).toBeUndefined();
    expect(codexLoginProvider(undefined)).toBeUndefined();
  });

  test('a provider that cannot be put together says why (the same words as the wrapper’s)', () => {
    const found = codexLoginProvider(
      template({
        env: { RESOURCE: 'x y' },
        codexProvider: { ...PROVIDER, baseUrl: 'https://{RESOURCE}.example.test/v1' },
      }),
    );
    expect(found).toEqual({
      kind: 'problem',
      problem: "its Codex provider's base URL needs RESOURCE set to a plain host name in the login's variables",
    });
  });
});
