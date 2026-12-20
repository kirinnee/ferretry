import { describe, expect, test } from 'bun:test';
import { addressField, looksRandom, suspectWords } from '../../../daemon/lib/adopt/suspects.ts';
import { fakeKey } from './support.ts';

/** A made-up random string, built here so that no file holds one. */
const RANDOM = ['q9Zt4LmW', '2xPd8RbK', '5sVn7HcJ'].join('');
const UUID = ['550e8400', 'e29b', '41d4', 'a716', '446655440000'].join('-');
const SHORT = ['hun', 'ter2x'].join('');

describe('which words of a command may hold a key', () => {
  test.each([
    ['a flag named like a key, the word after it', ['--api-key', SHORT], [1]],
    ['the same with =', [`--token=${SHORT}`], [0]],
    ['the same with :', [`--client-secret:${SHORT}`], [0]],
    ['pass, auth, credential, cookie', ['--password', SHORT, '--auth', SHORT, '--credentials', SHORT], [1, 3, 5]],
    ['a header flag, whatever the header', ['--header', 'X-Thing: v', '-H', 'A: b'], [1, 3]],
    ['a header written as one word', [`Authorization: Bearer ${SHORT}`], [0]],
    ['NAME=value', [`API_TOKEN=${SHORT}`], [0]],
    ['a quoted name', [`'apiKey'='${SHORT}'`], [0]],
    ['JSON with a credential field', [`{"apiKey":"${SHORT}"}`], [0]],
    ['docker -e NAME=value', ['run', '-e', 'DEBUG=1', 'image'], [2]],
    ['a shell line', ['sh', '-c', `API_KEY=${SHORT} npx thing`], [2]],
    ['a random word', [RANDOM], [0]],
    ['a random value of an ordinary flag', [`--team=${RANDOM}`], [0]],
    ['a uuid', [UUID], [0]],
    ['a known key shape', [fakeKey('a')], [0]],
    ['a random value after =', [`SESSION=${RANDOM}`], [0]],
    ['a sign-in in an address', [`postgres://u:${SHORT}@db.example.test/app`], [0]],
    ['the same under a name', [`DATABASE_URL=postgres://u:${SHORT}@db.example.test/app`], [0]],
  ])('%s', (_case, words, expected) => {
    expect([...suspectWords(words).keys()].sort()).toEqual(expected);
  });

  test.each([
    [['npx', '-y', '@modelcontextprotocol/server-sequential-thinking']],
    [['uvx', 'mcp-server-sqlite@0.6.2', '--db-path', '/nix/store/0c1x9a7bqk2m5d8f3h6j4l-sqlite/data.db']],
    [['docker', 'run', '-i', '--rm', 'ghcr.io/github/github-mcp-server']],
    [['docker', 'run', '-e', 'GITHUB_TOKEN', 'mcp/server:latest']],
    [['node', './dist/server.js', '--port', '3000', '--host', 'api.internal.example.test']],
    [['npx', 'mcp-remote', 'https://mcp.example.test/v1/sse', '--transport', 'http-only']],
    [['--log-level=debug', 'NODE_ENV=production', 'start:prod']],
  ])('leaves %j alone', words => {
    expect([...suspectWords(words)]).toEqual([]);
  });

  test('names the flag a value follows, never the value', () => {
    expect([...suspectWords(['--api-key', SHORT])]).toEqual([[1, '--api-key']]);
  });
});

describe('which part of an address may hold a key', () => {
  test.each([
    [`https://u:${SHORT}@h.example.test/`, 'the sign-in details before its host'],
    [`https://h.example.test/mcp?api_key=${SHORT}`, 'the “api_key” value of its address'],
    [`https://h.example.test/mcp?team=${RANDOM}`, 'the “team” value of its address'],
    [`https://h.example.test/mcp?${RANDOM}=1`, 'a query value of its address'],
    [`https://h.example.test/${RANDOM}/mcp`, 'a part of its address path'],
    [`https://h.example.test/${UUID}`, 'a part of its address path'],
    // Broken "%" escapes cannot be decoded; the part is judged as written.
    [`https://h.example.test/%zz${RANDOM}/mcp`, 'a part of its address path'],
    [`https://h.example.test/#${RANDOM}`, 'the part of its address after “#”'],
  ])('%s', (url, field) => {
    expect(addressField(new URL(url))).toBe(field);
  });

  test.each([
    'https://mcp.example.test/v1/mcp?team=a',
    'https://a-rather-long-host-name.internal.example.test/organisation/workspaces/current',
    'https://h.example.test/mcp?key=#section',
  ])('%s holds none', url => {
    expect(addressField(new URL(url))).toBeUndefined();
  });

  test('a long path or package name is no random string', () => {
    expect(looksRandom('/a/very/long/path/with/9f8e7d6c5b4a3f2e1d/in-it')).toBe(false);
    expect(looksRandom('@modelcontextprotocol/server-filesystem@2025.11.25')).toBe(false);
    expect(looksRandom(RANDOM)).toBe(true);
  });
});
