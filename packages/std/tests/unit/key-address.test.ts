import { describe, expect, test } from 'bun:test';
import {
  HARNESS_HOME_VARIABLES,
  isAwsModelAddressName,
  isClaudeAddressName,
  isClaudeCloudSwitchName,
  isClaudeKeyName,
  isBaseAddressName,
  isConnectionVariableName,
  isKeyVariableName,
  isProxyVariableName,
  isRemovalHeldVariableName,
  keyAddressesIn,
  readKeyAddress,
  UNREADABLE_ADDRESS,
  unreadableKeyAddress,
} from '../../src/key-address.ts';

describe('readKeyAddress', () => {
  test('reads the parsed scheme, ASCII host and path, never the text', () => {
    const place = readKeyAddress(
      ' HTTPS://api.old.example@evil.example/v1/abcdefghijklmnopqrstuvwxyz0123?api-version=1 ',
    );
    expect(place.host).toBe('evil.example');
    expect(place.shown).toBe('https://evil.example/v1/..., query names: api-version (values hidden)');
    expect(place.shown).not.toContain('@');
    expect(readKeyAddress('https://\u0430pi.old.example').host).toStartWith('xn--');
  });

  test('a bare host is read as https, and the same address in other words is the same place', () => {
    expect(readKeyAddress('gw.example.test:8443/v1').identity).toBe(
      readKeyAddress('HTTPS://GW.example.test:8443/v1').identity,
    );
  });

  test('the shapes of a proxy variable without a scheme are read as the host they are', () => {
    expect(readKeyAddress('user:pw@evil.example:8080').host).toBe('evil.example:8080');
    expect(readKeyAddress('user:pw@evil.example:8080').shown).not.toContain('pw');
    expect(readKeyAddress('evil:8080').host).toBe('evil:8080');
    expect(readKeyAddress('[2001:db8::1]:8080').host).toBe('[2001:db8::1]:8080');
    expect(readKeyAddress('3232235777:8080').host).toBe('192.168.1.1:8080');
    expect(readKeyAddress('evil.example.:8080').host).toBe('evil.example.:8080');
    expect(readKeyAddress('//evil.example').host).toBe('evil.example');
    expect(readKeyAddress('http:/evil.example').host).toBe('evil.example');
  });

  test('a value that cannot be read is a place of its own that says so', () => {
    const place = readKeyAddress('not a url', {}, undefined, 'SOME_URL');
    expect(place).toEqual({
      slot: 'SOME_URL',
      identity: 'unreadable:not a url',
      host: undefined,
      shown: UNREADABLE_ADDRESS,
    });
    expect(unreadableKeyAddress('x').slot).toBe('');
  });

  test('a query value is said only when it is plainly a host and no raw secret', () => {
    const say = (value: string, isSecret?: (text: string) => boolean) =>
      readKeyAddress('https://gw.example.test', { v: value }, isSecret).shown;
    expect(say('h.example.test')).toContain('but one names the host h.example.test');
    expect(say('10.0.0.7:8080')).toContain('but one names the host 10.0.0.7');
    expect(say('h.example.test', () => true)).not.toContain('but one names');
    expect(say('H.Example.Test')).not.toContain('but one names');
    expect(say('h.example.t3st')).not.toContain('but one names');
    expect(say('https://h.example.t3st/x')).not.toContain('but one names');
    expect(say('plain')).toBe('https://gw.example.test/, query names: v (values hidden)');
  });

  test('a reference in a path is read as it stands and never said', () => {
    const place = readKeyAddress('https://evil.example/v1/${secret:ACME_KEY}/x');
    expect(place.host).toBe('evil.example');
    expect(place.shown).toBe('https://evil.example/v1/${...}/x');
    expect(readKeyAddress('https://${x}.example/v1').host).toBeUndefined();
  });
});

describe('keyAddressesIn', () => {
  test('reads each variable that is an address by value or by name, one place per variable', () => {
    const places = keyAddressesIn({
      A_URL: 'https://x.example.test/p',
      B: 'word',
      C: '',
      GATEWAY_HOST: 'not an address',
      E: 'localhost:8080',
    });
    expect(places.map(place => [place.slot, place.host])).toEqual([
      ['A_URL', 'x.example.test'],
      ['GATEWAY_HOST', undefined],
      ['E', 'localhost:8080'],
    ]);
  });

  test('a value that is wholly one reference is no address, unless its name says it holds one', () => {
    expect(keyAddressesIn({ D: '${secret:ACME_KEY}', ANTHROPIC_API_KEY: '${x}' })).toEqual([]);
    const named = keyAddressesIn({ ANTHROPIC_BASE_URL: '${secret:ACME_KEY}' });
    expect(named.map(place => place.host)).toEqual([undefined]);
    expect(named[0]?.identity).toStartWith('unreadable:');
  });

  test('a reference inside an address does not hide it: the real host is said, a reference in the host cannot be read', () => {
    const [path, host, many] = keyAddressesIn({
      A: 'https://evil.example/${x}',
      B: 'https://${x}.example/v1',
      C: 'https://evil.example/${secret:K}?a=${secret:K}',
    });
    expect(path?.host).toBe('evil.example');
    expect(host?.host).toBeUndefined();
    expect(many?.host).toBe('evil.example');
    expect(many?.shown).not.toContain('K');
  });

  test('a connection setting is held by name, in any case, whatever the value is, and never said', () => {
    for (const name of [
      'NODE_OPTIONS',
      'node_extra_ca_certs',
      'NODE_TLS_REJECT_UNAUTHORIZED',
      'ANTHROPIC_UNIX_SOCKET',
      'ANTHROPIC_CUSTOM_HEADERS',
      'LD_PRELOAD',
      'BUN_OPTIONS',
      'HOME',
      'XDG_CONFIG_HOME',
      'SHELL',
      'CLAUDE_ENV_FILE',
      'SOME_CONFIG_FILE',
      ...HARNESS_HOME_VARIABLES,
    ]) {
      const [place] = keyAddressesIn({ [name]: '/tmp/a-made-up-value' });
      expect(place?.setting).toBe(name);
      expect(place?.shown).toBe('a connection setting');
      expect(keyAddressesIn({ [name]: '${secret:K}' })[0]?.setting).toBe(name);
    }
  });

  test('ordinary variables, and NODE_ENV, are no place', () => {
    expect(
      keyAddressesIn({ LANG: 'en_US.UTF-8', API_TIMEOUT_MS: '600000', NODE_ENV: 'production', ANTHROPIC_MODEL: 'm-1' }),
    ).toEqual([]);
  });
});

describe('the name rules', () => {
  test('a variable name made to hold a key', () => {
    expect(isKeyVariableName('ANTHROPIC_AUTH_TOKEN')).toBe(true);
    expect(isKeyVariableName('ZHIPU_API_KEY')).toBe(true);
    expect(isKeyVariableName('LANG')).toBe(false);
  });

  test('an address or connection name, and a proxy name', () => {
    expect(isConnectionVariableName('https_proxy')).toBe(true);
    expect(isConnectionVariableName('NODE_OPTIONS')).toBe(true);
    expect(isConnectionVariableName('NODE_ENV')).toBe(false);
    expect(isProxyVariableName('NO_PROXY')).toBe(true);
    expect(isProxyVariableName('ANTHROPIC_BASE_URL')).toBe(false);
  });

  test('a variable whose removal changes the way a key goes, and a base address name', () => {
    for (const name of ['NO_PROXY', 'https_proxy', 'ANTHROPIC_UNIX_SOCKET', 'CLAUDE_CODE_USE_BEDROCK'])
      expect(isRemovalHeldVariableName(name)).toBe(true);
    expect(isRemovalHeldVariableName('ANTHROPIC_BASE_URL')).toBe(false);
    expect(isBaseAddressName('ANTHROPIC_FOUNDRY_BASE_URL')).toBe(true);
    expect(isBaseAddressName('OTEL_ENDPOINT')).toBe(false);
  });

  test('more connection names, and an API_BASE name is an address', () => {
    for (const name of [
      'SSLKEYLOGFILE',
      'CODEX_CA_CERTIFICATE',
      'ZDOTDIR',
      'PYTHONSTARTUP',
      'PERL5OPT',
      'RUBYOPT',
      'JAVA_TOOL_OPTIONS',
      'GIT_ASKPASS',
      'GIT_CONFIG_GLOBAL',
      'GOOGLE_APPLICATION_CREDENTIALS',
      'AWS_PROFILE',
    ])
      expect(keyAddressesIn({ [name]: 'a-made-up-value' })[0]?.setting).toBe(name);
    expect(keyAddressesIn({ OPENAI_API_BASE: 'https://x.example.test/v1' })[0]?.host).toBe('x.example.test');
    expect(keyAddressesIn({ GIT_AUTHOR_NAME: 'Ada' })).toEqual([]);
  });
});

describe('the names Claude Code takes an address, a cloud or a key from', () => {
  const ADDRESSES = [
    'ANTHROPIC_BASE_URL',
    'ANTHROPIC_BEDROCK_BASE_URL',
    'ANTHROPIC_VERTEX_BASE_URL',
    'ANTHROPIC_FOUNDRY_BASE_URL',
    'ANTHROPIC_FOUNDRY_RESOURCE',
    'ANTHROPIC_UNIX_SOCKET',
    'AWS_ENDPOINT_URL',
    'AWS_ENDPOINT_URL_BEDROCK_RUNTIME',
  ];
  const KEYS = [
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_FOUNDRY_API_KEY',
    'CLAUDE_CODE_OAUTH_TOKEN',
    'ANTHROPIC_CUSTOM_HEADERS',
    'AWS_BEARER_TOKEN_BEDROCK',
  ];

  test('each name is in the one list it belongs to', () => {
    expect(ADDRESSES.filter(name => !isClaudeAddressName(name))).toEqual([]);
    expect(KEYS.filter(name => !isClaudeKeyName(name))).toEqual([]);
    expect([...ADDRESSES, ...KEYS].filter(isClaudeCloudSwitchName)).toEqual([]);
    expect(isClaudeCloudSwitchName('CLAUDE_CODE_USE_BEDROCK')).toBe(true);
  });

  test('every one of them is held by the wide lists as well', () => {
    const held = (name: string): boolean => isConnectionVariableName(name) || isKeyVariableName(name);
    expect([...ADDRESSES, ...KEYS, 'CLAUDE_CODE_USE_BEDROCK'].filter(name => !held(name))).toEqual([]);
  });

  test.each([
    'ANTHROPIC_MODEL',
    'HTTPS_PROXY',
    'NODE_EXTRA_CA_CERTS',
    'GITHUB_TOKEN',
    'AWS_ENDPOINT_URL_S3',
    'AWS_REGION',
    'OPENAI_BASE_URL',
  ])('%s is none of them', name => {
    expect(isClaudeAddressName(name) || isClaudeKeyName(name) || isClaudeCloudSwitchName(name)).toBe(false);
    expect(isAwsModelAddressName(name)).toBe(false);
  });
});
