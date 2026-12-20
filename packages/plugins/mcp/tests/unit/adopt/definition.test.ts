import { describe, expect, test } from 'bun:test';
import { blockedReason, isKey, itemOf, secretNameFor, shownDefinition } from '../../../daemon/lib/adopt/definition.ts';
import type { McpDeclaration } from '../../../daemon/lib/inventory/declarations.ts';
import { address, command, fakeKey, KEY } from './support.ts';

const PASSWORD = ['pass', 'word', 'fake', 'Zq81'].join('-');
const RANDOM = 'q9Zt4LmW2xPd8RbK5sVn';

describe('which values are keys', () => {
  test.each([
    ['ACME_TOKEN', KEY, true],
    ['ANYTHING', KEY, true],
    ['DB_PASSWORD', PASSWORD, true],
    ['API_TOKEN', '${API_TOKEN}', false],
    ['API_TOKEN', '${secret:WORK}', false],
    ['LOG_LEVEL', 'debug', false],
  ])('%s', (name, value, expected) => {
    expect(isKey(name, value)).toBe(expected);
  });
});

describe('what a person is shown before the yes', () => {
  test('the whole command, a key after its flag hidden, a short value under a credential name left out', () => {
    const actual = shownDefinition(command('a', { B: '2', A_KEY: 'x1' }, ['run', '--token', KEY]));

    expect(actual.command).toBe('npx');
    expect(actual.args?.slice(0, 2)).toEqual(['run', '--token']);
    expect(actual.env).toEqual([
      { name: 'A_KEY', key: true },
      { name: 'B', value: '2', key: false },
    ]);
    expect(JSON.stringify(actual)).not.toContain(KEY);
  });

  test.each([
    ['a plain address whole', 'https://mcp.example.test/v1/mcp?team=a', 'https://mcp.example.test/v1/mcp?team=a'],
    [
      'a key in the query by its name',
      `https://mcp.example.test/mcp?api_key=${RANDOM}`,
      'https://mcp.example.test/mcp?api_key=‹api_key›',
    ],
    ['a random path segment hidden', `https://mcp.example.test/${RANDOM}/mcp`, 'https://mcp.example.test/‹key›/mcp'],
    ['a sign-in in the address hidden', 'https://u:p@mcp.example.test/mcp', 'https://‹sign-in›@mcp.example.test/mcp'],
    ['a key shape in the host hidden', `https://${fakeKey('c').toLowerCase()}.example.test/`, undefined],
    ['text that is no address', 'not an address', '‹an address that does not parse›'],
  ])('shows %s', (_case, url, expected) => {
    const actual = shownDefinition(address('w', url));

    if (expected === undefined) expect(actual.url).toContain('‹key›');
    else expect(actual.url).toBe(expected);
  });
});

describe('why a declaration cannot be added', () => {
  const cases: readonly (readonly [string, McpDeclaration, string | undefined])[] = [
    ['a plain command', command('a'), undefined],
    ['a plain address', address('w', 'https://mcp.example.test/mcp'), undefined],
    ['an ambiguous entry', { ...command('a'), unapprovable: 'Both a command and a url.' }, 'Both a command'],
    ['an invisible character', command('a', {}, ['x‮y']), 'invisible character'],
    ['a key after a flag', command('a', {}, ['--api-key', RANDOM]), 'written into its command'],
    ['a key on its own', command('a', {}, [KEY]), 'written into its command'],
    ['an invisible character in an address', address('w', 'https://a.example.test/​'), 'invisible'],
    ['headers', address('w', 'https://a.example.test/', { headers: { Authorization: 'x' } }), 'its own headers'],
    ['a header helper', address('w', 'https://a.example.test/', { headersHelper: 'x' }), 'its own headers'],
    ['a bearer variable', address('w', 'https://a.example.test/', { bearerVariable: 'T' }), 'its own headers'],
    ['text that is no address', address('w', 'nope'), 'does not parse'],
    ['a key in the address', address('w', `https://a.example.test/?token=${RANDOM}`), 'written into its address'],
    ['a variable the store cannot hold', command('a', { '1BAD': 'x' }), 'cannot add it as written'],
  ];

  test.each(cases)('%s', (_case, declaration, words) => {
    const actual = blockedReason(declaration);

    if (words === undefined) expect(actual).toBeUndefined();
    else expect(actual).toContain(words);
  });
});

describe('the item a declaration becomes', () => {
  test('a secret is named for the server and the variable, within the store’s limit', () => {
    const long = secretNameFor('a-very-long-server-name-for-testing', 'AN_EVEN_LONGER_VARIABLE_NAME_TOKEN');

    expect(secretNameFor('my-server', 'api.key')).toBe('MCPKEY_MY_SERVER_API_KEY');
    expect(long).toHaveLength(64);
    expect(long).toMatch(/^MCPKEY_[A-Z0-9_]+$/u);
  });

  test('keeps plain values and names the secrets; leaves out what is empty', () => {
    const keyed = itemOf(command('a', { T_TOKEN: KEY, MODE: 'x' }), 'a', false);
    const bare = itemOf(command('a', {}, []), 'a', false);

    expect(keyed).toEqual({
      item: { command: 'npx', args: ['acme-server'], env: { T_TOKEN: '${secret:MCPKEY_A_T_TOKEN}', MODE: 'x' } },
      secrets: [{ name: 'MCPKEY_A_T_TOKEN', value: KEY }],
    });
    expect(bare).toEqual({ item: { command: 'npx' }, secrets: [] });
  });
});
