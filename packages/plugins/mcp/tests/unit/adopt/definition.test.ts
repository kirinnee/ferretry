import { describe, expect, test } from 'bun:test';
import { blockedReason, itemOf, secretNameFor, shownDefinition } from '../../../daemon/lib/adopt/definition.ts';
import type { McpDeclaration } from '../../../daemon/lib/inventory/declarations.ts';
import { address, command, fakeKey, KEY } from './support.ts';

const RANDOM = ['q9Zt4LmW', '2xPd8RbK', '5sVn'].join('');
const SHORT = ['hun', 'ter2'].join('');
const NONE: ReadonlySet<string> = new Set();

describe('what a person is shown before the yes', () => {
  test('the whole command, a key after its flag hidden, a value only when it stays plain', () => {
    const actual = shownDefinition(
      command('a', { MODE: 'debug', A_KEY: KEY }, ['run', '--token', KEY]),
      new Set(['MODE']),
    );

    expect(actual).toEqual({
      command: 'npx',
      args: ['run', '--token', '‹kept secret›'],
      env: [{ name: 'A_KEY' }, { name: 'MODE', value: 'debug' }],
      headers: [],
    });
    expect(JSON.stringify(actual)).not.toContain(KEY);
  });

  test('headers by their names alone', () => {
    const actual = shownDefinition(
      address('w', 'https://a.example.test/mcp', { headers: { 'X-B': KEY, A: KEY } }),
      NONE,
    );

    expect(actual).toEqual({ url: 'https://a.example.test/mcp', env: [], headers: ['A', 'X-B'] });
  });

  test.each([
    ['a plain address whole', 'https://mcp.example.test/v1/mcp?team=a', 'https://mcp.example.test/v1/mcp?team=a'],
    [
      'a key in the query',
      `https://mcp.example.test/mcp?api_key=${RANDOM}`,
      'https://mcp.example.test/mcp?api_key=‹kept secret›',
    ],
    ['a random path segment', `https://mcp.example.test/${RANDOM}/mcp`, 'https://mcp.example.test/‹kept secret›/mcp'],
    ['a sign-in', `https://u:${SHORT}@mcp.example.test/mcp`, 'https://‹kept secret›@mcp.example.test/mcp'],
    ['a random fragment', `https://mcp.example.test/mcp#${RANDOM}`, 'https://mcp.example.test/mcp#‹kept secret›'],
    ['a plain fragment', 'https://mcp.example.test/mcp#top', 'https://mcp.example.test/mcp#top'],
    ['a key shape in the host', `https://${fakeKey('c').toLowerCase()}.example.test/`, undefined],
    ['text that is no address', 'not an address', '‹an address that does not parse›'],
  ])('shows %s', (_case, url, expected) => {
    const actual = shownDefinition(address('w', url), NONE);

    if (expected === undefined) expect(actual.url).toContain('‹kept secret›');
    else expect(actual.url).toBe(expected);
  });
});

describe('why a declaration cannot be added', () => {
  const cases: readonly (readonly [string, McpDeclaration, string | undefined])[] = [
    ['a plain command', command('a'), undefined],
    ['a plain address', address('w', 'https://mcp.example.test/mcp'), undefined],
    ['a variable that is a secret', command('a', { A: KEY }), undefined],
    ['an ambiguous entry', { ...command('a'), unapprovable: 'Both a command and a url.' }, 'Both a command'],
    ['an invisible character', command('a', {}, ['x‮y']), 'invisible character'],
    ['a key after a flag', command('a', {}, ['--api-key', SHORT]), 'Its argument 2 (after --api-key) may hold a key'],
    ['a key on its own', command('a', {}, [KEY]), 'Its argument 1 may hold a key'],
    ['a key as the program', { ...command('a'), command: KEY } as McpDeclaration, 'Its command may hold a key'],
    ['a variable reading another', command('a', { A: '${HOME}/x' }), 'variable A reads another variable'],
    ['a short value', command('a', { PIN: '1234' }), 'variable PIN is too short to be kept as a secret'],
    ['an empty value', command('a', { A: '' }), 'variable A is too short'],
    ['a value too long', command('a', { A: 'x'.repeat(20_000) }), 'variable A is too long'],
    ['an invisible character in an address', address('w', 'https://a.example.test/​'), 'invisible'],
    ['headers', address('w', 'https://a.example.test/', { headers: { Authorization: 'x' } }), 'its own headers'],
    ['a header helper', address('w', 'https://a.example.test/', { headersHelper: 'x' }), 'its own headers'],
    ['a bearer variable', address('w', 'https://a.example.test/', { bearerVariable: 'T' }), 'its own headers'],
    ['text that is no address', address('w', 'nope'), 'does not parse'],
    ['a key in the address', address('w', `https://a.example.test/?token=${SHORT}`), 'the “token” value'],
    ['a variable name no item takes', command('a', { '1BAD': KEY }), 'cannot add it as written: check env'],
  ];

  test.each(cases)('%s', (_case, declaration, words) => {
    const actual = blockedReason(declaration, NONE);

    if (words === undefined) expect(actual).toBeUndefined();
    else expect(actual).toContain(words);
    for (const value of [KEY, SHORT]) expect(actual ?? '').not.toContain(value);
  });

  test('a short value that stays plain is no reason', () => {
    expect(blockedReason(command('a', { DEBUG: '1' }), new Set(['DEBUG']))).toBeUndefined();
  });
});

describe('the item a declaration becomes', () => {
  test('a secret is named for the server and the variable, within the store’s limit', () => {
    const long = secretNameFor('a-very-long-server-name-for-testing', 'AN_EVEN_LONGER_VARIABLE_NAME_TOKEN');

    expect(secretNameFor('my-server', 'api.key')).toBe('MCPKEY_MY_SERVER_API_KEY');
    expect(long).toHaveLength(64);
    expect(long).toMatch(/^MCPKEY_[A-Z0-9_]+$/u);
  });

  test('writes the plain values and names a secret for every other', () => {
    const actual = itemOf(command('a', { HOST: 'ordinary-words', MODE: 'debug' }), 'a', false, new Set(['MODE']));
    const bare = itemOf(command('a', {}, []), 'a', false, NONE);

    expect(actual).toEqual({
      item: { command: 'npx', args: ['acme-server'], env: { HOST: '${secret:MCPKEY_A_HOST}', MODE: 'debug' } },
      secrets: [{ name: 'MCPKEY_A_HOST', value: 'ordinary-words' }],
    });
    expect(bare).toEqual({ item: { command: 'npx' }, secrets: [] });
  });
});
