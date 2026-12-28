import { describe, expect, test } from 'bun:test';
import { settingsAddressSentences } from '../../contract/address-facts.ts';
import { configAssignments } from '../../contract/launch-flags.ts';

const item = (settings: Record<string, unknown>, flags: string[] = []) => ({ settings, flags });
const BASE = item({}, ['--search']);
const said = (before: ReturnType<typeof item> | undefined, after: ReturnType<typeof item>): string =>
  settingsAddressSentences(before, after).join(' | ');

describe('settingsAddressSentences', () => {
  test('a base URL by flag, in every spelling, says the host first', () => {
    for (const flags of [
      ['-c', 'model_providers.acme.base_url="https://new.example.test/v1"'],
      ['-cmodel_providers.acme.base_url="https://new.example.test/v1"'],
      ['--config', 'model_providers.acme.base_url="https://new.example.test/v1"'],
      ['--config=model_providers.acme.base_url="https://new.example.test/v1"'],
      ['-c', '"model_providers"."acme"."base_url"="https://new.example.test/v1"'],
    ])
      expect(said(BASE, item({}, ['--search', ...flags]))).toBe(
        "a Codex setting would send a login's key to new.example.test (model_providers.acme.base_url)",
      );
  });

  test('the key variable, the provider choice and a whole provider table are held, in the document too', () => {
    expect(said(BASE, item({ model_providers: { acme: { env_key: 'OTHER_API_KEY' } } }))).toContain(
      'model_providers.acme.env_key',
    );
    expect(said(BASE, item({ model_provider: 'acme' }))).toContain('which provider');
    expect(said(BASE, item({}, ['-c', 'model_providers.acme={ base_url = "https://new.example.test" }']))).toContain(
      'model_providers.acme',
    );
    expect(said(BASE, item({ model_providers: { acme: { query_params: { v: '2' } } } }))).toContain('query_params.v');
    expect(said(BASE, item({ openai_base_url: 'https://new.example.test/v1' }))).toContain('new.example.test');
  });

  test('an address is compared by what it parses to, not by its text', () => {
    const at = (url: string) => item({ model_providers: { acme: { base_url: url } } });
    expect(settingsAddressSentences(at('https://old.example.test/v1'), at('HTTPS://OLD.example.test/v1'))).toEqual([]);
    expect(said(at('https://old.example.test/v1'), at('https://old.example.test@evil.example/v1'))).toContain(
      'evil.example',
    );
    expect(said(undefined, at('not a url'))).toContain('cannot be read');
  });

  test('a new item and a number, an unchanged fact and an unrelated change are read as they are', () => {
    expect(said(undefined, item({ model_providers: { acme: { base_url: 'https://new.example.test' } } }))).toContain(
      'new.example.test',
    );
    expect(said(undefined, item({ model_provider_count: 3, model_providers: { acme: { retries: 3 } } }))).toContain(
      'model_providers.acme.retries',
    );
    const same = item({ model_provider: 'acme' }, ['-c', 'model_provider="acme"']);
    expect(settingsAddressSentences(same, same)).toEqual([]);
    expect(
      settingsAddressSentences(
        BASE,
        item({ model_reasoning_effort: 'low' }, ['--search', '-c', 'model_reasoning_effort="low"']),
      ),
    ).toEqual([]);
  });
});

describe('configAssignments', () => {
  test('only the values of -c and --config', () => {
    expect(configAssignments(['--search', '-c', 'a=1', '--config=b=2', '--model', 'x', '-c'])).toEqual(['a=1', 'b=2']);
  });

  test('an inline table under mcp_servers or profiles, in a flag, is held whole; a server name with a dot is read like any other', () => {
    for (const flag of [
      'mcp_servers.x={url="https://evil.example",bearer_token_env_var="KEY"}',
      'mcp_servers={x={url="https://evil.example"}}',
      'profiles.a={model_provider="evil"}',
      'profiles={a={model_provider="evil"}}',
    ])
      expect(said(BASE, item({}, ['--search', '-c', flag]))).toContain('changes which provider or key variable');
    expect(said(BASE, item({ mcp_servers: { 'a.b': { url: 'https://evil.example' } } }))).toContain('evil.example');
    expect(said(BASE, item({ profiles: { p: { model_provider: 'evil' } } }))).toContain('profiles.p.model_provider');
    expect(said(BASE, item({}, ['--search', '-c', 'profiles.p.model_provider="x"']))).toContain(
      'profiles.p.model_provider',
    );
    expect(said(BASE, item({ mcp_servers: { x: { command: 'tool' } } }))).toBe('');
  });

  test('model_provider or a base URL taken away is held, and said without a value', () => {
    const before = item({ model_provider: 'acme', openai_base_url: 'https://gw.example.test', note: 'x' }, [
      '--search',
    ]);
    expect(said(before, item({ openai_base_url: 'https://gw.example.test', note: 'x' }, ['--search']))).toBe(
      "a Codex setting no longer sets model_provider, so a login's key may go to the program's own address",
    );
    expect(said(before, item({ model_provider: 'acme', note: 'x' }, ['--search']))).toContain('openai_base_url');
    expect(
      said(before, item({ model_provider: 'acme', openai_base_url: 'https://gw.example.test' }, ['--search'])),
    ).toBe('');
  });
});
