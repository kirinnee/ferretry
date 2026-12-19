import { describe, expect, it } from 'bun:test';
import { planDerivedModelList } from '../../../daemon/lib/provider-probe/derived-list.ts';
import { credentialOf } from '../../../daemon/lib/shared/credential.ts';
import type { LoginFile } from '../../../contract/index.ts';

const login = (env: Record<string, string>, extra: Record<string, unknown> = {}) =>
  credentialOf({ harness: 'claude-code', store: 'environment', env, ...extra } as unknown as LoginFile);

describe('planDerivedModelList', () => {
  it('should read <base>/v1/models with the Anthropic auth token as a bearer, on the login’s own host', () => {
    const plan = planDerivedModelList(
      login({ ANTHROPIC_BASE_URL: 'https://gw.example.com/', ANTHROPIC_AUTH_TOKEN: '${secret:GW_KEY}' }),
    );
    expect(plan).toMatchObject({
      kind: 'authorized',
      secretName: 'GW_KEY',
      hosts: ['gw.example.com'],
      spends: 'nothing',
      placement: { header: 'authorization', scheme: 'Bearer' },
      request: {
        method: 'GET',
        url: 'https://gw.example.com/v1/models',
        timeoutMs: 10_000,
        maxResponseBytes: 524_288,
      },
    });
  });

  it('should send an Anthropic API key as x-api-key, without a scheme, to a server on this machine over http', () => {
    const plan = planDerivedModelList(
      login({ ANTHROPIC_BASE_URL: 'http://127.0.0.1:8080', ANTHROPIC_API_KEY: '${secret:GW_KEY}' }),
    );
    expect(plan).toMatchObject({
      hosts: ['127.0.0.1:8080'],
      placement: { header: 'x-api-key' },
      request: { url: 'http://127.0.0.1:8080/v1/models' },
    });
    expect((plan as { placement: object }).placement).not.toHaveProperty('scheme');
  });

  it('should read an OpenAI-style login at <base>/models', () => {
    const plan = planDerivedModelList(
      login({ OPENAI_BASE_URL: 'https://gw.example.com/v1', OPENAI_API_KEY: '${secret:OAI}' }),
    );
    expect(plan).toMatchObject({ secretName: 'OAI', request: { url: 'https://gw.example.com/v1/models' } });
  });

  it.each([
    [
      'plain http off this machine',
      { ANTHROPIC_BASE_URL: 'http://gw.example.com', ANTHROPIC_AUTH_TOKEN: '${secret:K}' },
    ],
    [
      'an address with a name and password in it',
      { ANTHROPIC_BASE_URL: 'https://u:p@gw.example.com', ANTHROPIC_AUTH_TOKEN: '${secret:K}' },
    ],
    [
      'an address that is not plain',
      { ANTHROPIC_BASE_URL: 'https://${secret:H}.example.com', ANTHROPIC_AUTH_TOKEN: '${secret:K}' },
    ],
    [
      'a key that is not one whole reference',
      { ANTHROPIC_BASE_URL: 'https://gw.example.com', ANTHROPIC_AUTH_TOKEN: 'Bearer ${secret:K}' },
    ],
    ['no key', { ANTHROPIC_BASE_URL: 'https://gw.example.com' }],
    ['no address', { ANTHROPIC_AUTH_TOKEN: '${secret:K}' }],
    ['a key of another family', { ANTHROPIC_BASE_URL: 'https://gw.example.com', OPENAI_API_KEY: '${secret:K}' }],
  ])('should make no request for %s', (_name, env) => {
    expect(planDerivedModelList(login(env))).toBeUndefined();
  });

  it('should make no request for a login made from a preset, or one that is not an environment login', () => {
    const env = { ANTHROPIC_BASE_URL: 'https://gw.example.com', ANTHROPIC_AUTH_TOKEN: '${secret:K}' };
    expect(planDerivedModelList(login(env, { preset: 'deepseek' }))).toBeUndefined();
    expect(
      planDerivedModelList(credentialOf({ harness: 'claude-code', store: 'ferretry' } as unknown as LoginFile)),
    ).toBeUndefined();
  });
});
