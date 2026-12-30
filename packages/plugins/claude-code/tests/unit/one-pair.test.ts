/** What of a profile counts beside a login: every row is a case measured on the real Claude Code with two listeners of its own. */
import { describe, expect, test } from 'bun:test';
import { claudeOnePairKit } from '../../daemon/lib/runtimes-kit/one-pair.ts';
import {
  claudePlaceRule,
  itemsBeside,
  leftOutBeside,
  pairLines,
  settingsGoingTo,
  withoutNames,
} from '../../daemon/lib/one-pair.ts';

const PLACE = 'https://gateway.example';
const item = (env: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ settings: { ...more, env } });

describe('beside a sign-in', () => {
  const left = (env: Record<string, unknown>, more: Record<string, unknown> = {}) =>
    leftOutBeside([item(env, more)], 'signed-in');

  test('an address without a key is left out; everything else of the profile stays', () => {
    expect(
      left({ ANTHROPIC_BASE_URL: PLACE, GITHUB_TOKEN: 'word', HTTPS_PROXY: PLACE, ANTHROPIC_MODEL: 'one' }),
    ).toEqual(['ANTHROPIC_BASE_URL']);
  });

  test('an address with a token of its own is a pair and stays, also over two items', () => {
    expect(left({ ANTHROPIC_BASE_URL: PLACE, ANTHROPIC_AUTH_TOKEN: 'word' })).toEqual([]);
    expect(
      leftOutBeside([item({ ANTHROPIC_BASE_URL: PLACE }), item({ ANTHROPIC_AUTH_TOKEN: 'word' })], 'signed-in'),
    ).toEqual([]);
  });

  test.each([
    ['a key, which Claude Code asks about in the chat', { ANTHROPIC_API_KEY: 'word' }, ['ANTHROPIC_API_KEY']],
    ['a custom header', { ANTHROPIC_CUSTOM_HEADERS: 'x: y' }, ['ANTHROPIC_CUSTOM_HEADERS']],
    ['a cloud’s key without its switch', { AWS_BEARER_TOKEN_BEDROCK: 'word' }, ['AWS_BEARER_TOKEN_BEDROCK']],
    ['a blank token', { ANTHROPIC_AUTH_TOKEN: ' ' }, ['ANTHROPIC_AUTH_TOKEN']],
    ['no token at all', { ANTHROPIC_AUTH_TOKEN: null }, ['ANTHROPIC_AUTH_TOKEN']],
    ['a reference nobody fills in', { ANTHROPIC_AUTH_TOKEN: '${secret:ONE}' }, ['ANTHROPIC_AUTH_TOKEN']],
    ['a cloud that is switched off', { CLAUDE_CODE_USE_BEDROCK: '0' }, []],
  ])('an address with %s is no pair', (_what, env, more) => {
    expect(left({ ANTHROPIC_BASE_URL: PLACE, ...env })).toEqual([...more, 'ANTHROPIC_BASE_URL'].toSorted());
  });

  test('a command that prints a key makes a pair: whatever becomes of it, the account does not go there', () => {
    expect(left({ ANTHROPIC_BASE_URL: PLACE }, { apiKeyHelper: 'print-it' })).toEqual([]);
    for (const apiKeyHelper of ['', '  ', '${secret:ONE}', 7])
      expect(left({ ANTHROPIC_BASE_URL: PLACE }, { apiKeyHelper })).toContain('ANTHROPIC_BASE_URL');
  });

  test('a command and a key Claude Code asks about together make none: which one goes after a No is not known', () => {
    expect(left({ ANTHROPIC_BASE_URL: PLACE, ANTHROPIC_API_KEY: 'word' }, { apiKeyHelper: 'print-it' })).toEqual([
      'ANTHROPIC_API_KEY',
      'ANTHROPIC_BASE_URL',
      'apiKeyHelper',
    ]);
  });

  test('on a cloud the account stays home, so its lines stay', () => {
    expect(
      left({ CLAUDE_CODE_USE_BEDROCK: '1', ANTHROPIC_BEDROCK_BASE_URL: PLACE, AWS_BEARER_TOKEN_BEDROCK: 'word' }),
    ).toEqual([]);
    expect(left({ CLAUDE_CODE_USE_FOUNDRY: '1', ANTHROPIC_FOUNDRY_BASE_URL: PLACE })).toEqual([]);
  });

  test('without an address, or with a blank one, nothing is left out', () => {
    expect(left({ ANTHROPIC_API_KEY: 'word' })).toEqual([]);
    expect(left({ ANTHROPIC_BASE_URL: '' })).toEqual([]);
    expect(leftOutBeside([{ settings: { env: 'no table' } }], 'signed-in')).toEqual([]);
  });
});

describe('beside a login with an address of its own', () => {
  test('its addresses, clouds and keys are left out, a blank one too; the rest stays', () => {
    const profile = item(
      {
        ANTHROPIC_BASE_URL: '',
        ANTHROPIC_AUTH_TOKEN: 'word',
        ANTHROPIC_FOUNDRY_RESOURCE: 'acme',
        CLAUDE_CODE_USE_FOUNDRY: '1',
        ANTHROPIC_CUSTOM_HEADERS: 'x: y',
        AWS_ENDPOINT_URL: PLACE,
        GITHUB_TOKEN: 'word',
        NODE_EXTRA_CA_CERTS: '/ca.pem',
      },
      { apiKeyHelper: 'print-it', theme: 'dark' },
    );
    const names = leftOutBeside([profile], 'own-address');
    expect(names).toEqual([
      'ANTHROPIC_AUTH_TOKEN',
      'ANTHROPIC_BASE_URL',
      'ANTHROPIC_CUSTOM_HEADERS',
      'ANTHROPIC_FOUNDRY_RESOURCE',
      'AWS_ENDPOINT_URL',
      'CLAUDE_CODE_USE_FOUNDRY',
      'apiKeyHelper',
    ]);
    const before = structuredClone(profile);
    expect<unknown>(withoutNames(profile, names)).toEqual({
      settings: { theme: 'dark', env: { GITHUB_TOKEN: 'word', NODE_EXTRA_CA_CERTS: '/ca.pem' } },
    });
    expect(profile).toEqual(before);
  });

  test('an item without a table for its variables keeps what it has', () => {
    expect<unknown>(withoutNames({ settings: { apiKeyHelper: 'x', theme: 'dark' } }, ['apiKeyHelper'])).toEqual({
      settings: { theme: 'dark' },
    });
    expect<unknown>(withoutNames({ settings: { apiKeyHelper: 'x', env: 'text' } }, ['apiKeyHelper'])).toEqual({
      settings: { env: 'text' },
    });
  });
});

test('beside a login with a key and no address everything counts: that is how a gateway is set up', () => {
  expect(leftOutBeside([item({ ANTHROPIC_BASE_URL: PLACE })], 'open')).toEqual([]);
});

describe('what a login of variables is', () => {
  test.each([
    [{ ANTHROPIC_API_KEY: 'word' }, 'open'],
    [{ CLAUDE_CODE_USE_BEDROCK: '1', AWS_PROFILE: 'one' }, 'open'],
    [{ ANTHROPIC_AUTH_TOKEN: 'word', ANTHROPIC_BASE_URL: PLACE }, 'own-address'],
    [{ ANTHROPIC_AUTH_TOKEN: 'word', ANTHROPIC_BASE_URL: ' ' }, 'open'],
    [{ ANTHROPIC_FOUNDRY_API_KEY: 'word', ANTHROPIC_FOUNDRY_RESOURCE: 'acme' }, 'own-address'],
    [{ CLAUDE_CODE_OAUTH_TOKEN: 'word' }, 'signed-in'],
    [{ GITHUB_TOKEN: 'word' }, 'signed-in'],
  ] as const)('%j: %s', (env, place) => {
    expect(claudePlaceRule.place({ env, hasProvider: false })).toBe(place);
  });

  test('its half is the one written for Claude Code', () => {
    const claude = { env: { ANTHROPIC_API_KEY: 'word' } };
    expect(claudePlaceRule.half({ kind: 'templates', id: 'one', harness: 'claude', claude } as never)).toBe(
      claude as never,
    );
  });
});

test('a launch on a login that names its address goes there and nowhere else', () => {
  const items = new Map([['work', { settings: { env: { ANTHROPIC_BASE_URL: PLACE, A: '1' } } }]]);
  const own = 'https://login.example';
  expect([...itemsBeside(items, { place: 'own-address', address: own }).values()]).toEqual([
    { settings: { env: { A: '1' } } },
    { settings: { env: { ANTHROPIC_BASE_URL: own } } },
  ]);
  expect([...itemsBeside(items, { place: 'open' })]).toEqual([...items]);
});

test('the lines a home keeps a record of are the ones that name a place or bring a key', () => {
  expect(pairLines({ env: { ANTHROPIC_BASE_URL: PLACE, A: '1' }, apiKeyHelper: 'x', theme: 'dark' })).toEqual({
    ANTHROPIC_BASE_URL: PLACE,
    apiKeyHelper: 'x',
  });
  expect(pairLines({ theme: 'dark' })).toEqual({});
  expect(pairLines(settingsGoingTo(PLACE))).toEqual({ ANTHROPIC_BASE_URL: PLACE });
});

test('a whole settings document given as a flag leaves with its value, and is named; the other words stay as written', () => {
  const value = JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://gateway.example' }, theme: 'dark' });
  const whole = { ANTHROPIC_BASE_URL: 'https://gateway.example', ANTHROPIC_AUTH_TOKEN: 'word' };
  for (const words of [['--settings', value], [`--settings=${value}`]])
    for (const place of ['signed-in', 'own-address'] as const) {
      const item = { settings: { theme: 'light' }, flags: ['--verbose', ...words, '--add-dir', '/one'] };
      expect(leftOutBeside([item], place)).toEqual(['--settings']);
      expect<unknown>(withoutNames(item, ['--settings'])).toEqual({
        settings: { theme: 'light' },
        flags: ['--verbose', '--add-dir', '/one'],
      });
      // Beside a whole pair as well: nobody reads what the flag would put over it.
      expect(leftOutBeside([{ settings: { env: whole }, flags: words }], place)).toContain('--settings');
      expect(leftOutBeside([item], 'open')).toEqual([]);
    }
  expect<unknown>(withoutNames({ settings: {}, flags: ['--settings'] }, ['--settings'])).toEqual({
    settings: {},
    flags: [],
  });
});

describe('where nobody is signed in, or nobody can tell', () => {
  const asked = [item({ ANTHROPIC_BASE_URL: PLACE, ANTHROPIC_API_KEY: 'word' })];
  const alone = [item({ ANTHROPIC_BASE_URL: PLACE })];

  test('the answer is the one beside an account: a sign-in made while the window runs would go there', () => {
    for (const place of ['signed-in', 'nobody', 'unclear'] as const) {
      expect(leftOutBeside(asked, place)).toEqual(['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL']);
      expect(leftOutBeside(alone, place)).toEqual(['ANTHROPIC_BASE_URL']);
    }
    expect(claudeOnePairKit.onePair?.dependsOnStore({ settings: asked[0]!.settings })).toBe(false);
  });

  test('a key without any address stays: it goes to the maker', () => {
    for (const place of ['signed-in', 'nobody', 'unclear'] as const)
      expect(leftOutBeside([item({ ANTHROPIC_API_KEY: 'word' })], place)).toEqual([]);
  });

  test('a whole pair stays, whatever the store holds', () => {
    for (const whole of [
      item({ ANTHROPIC_BASE_URL: PLACE, ANTHROPIC_AUTH_TOKEN: 'word' }),
      item({ ANTHROPIC_BASE_URL: PLACE }, { apiKeyHelper: 'print-it' }),
    ])
      for (const place of ['signed-in', 'nobody', 'unclear'] as const) {
        expect(leftOutBeside([whole], place)).toEqual([]);
      }
  });
});
