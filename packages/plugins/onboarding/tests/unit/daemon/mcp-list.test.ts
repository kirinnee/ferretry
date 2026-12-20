import { describe, expect, test } from 'bun:test';
import { McpListRowSchema } from '../../../contract/index.ts';
import {
  dedupeKey,
  type FoundServer,
  keyAlsoIn,
  keyNamesOf,
  listServers,
  suggestedLayer,
} from '../../../daemon/lib/mcp-list.ts';

// An obviously fake key, built at run time so no key-shaped text sits in the file.
const fakeKey = (): string => ['sk', 'ant', 'FAKE'.repeat(8)].join('-');

const harness = (_name: string, file = '~/.claude.json', harnessId = 'claude-code') =>
  ({ harness: harnessId, file, scope: 'harness' }) as const;
const repo = (file: string, repoName: string) => ({ harness: 'repo', file, scope: 'repo', repo: repoName }) as const;

describe('dedupeKey', () => {
  test('uses the full MCP identity and ignores a declaration without a target', () => {
    const identity = 'a'.repeat(64);
    expect(dedupeKey({ name: 'a', command: 'npx', identity, where: harness('a') })).toBe(identity);
    expect(dedupeKey({ name: 'a', identity, where: harness('a') })).toBeUndefined();
  });
});

describe('keyNamesOf', () => {
  test('names the variables that hold a key, never a pointer or a plain value', () => {
    const server: FoundServer = {
      identity: 'a'.repeat(64),
      name: 'a',
      command: 'x',
      env: { API_KEY: fakeKey(), TOKEN: '${secret:GITHUB_TOKEN}', MODE: 'fast' },
      where: harness('a'),
    };
    expect(keyNamesOf(server)).toEqual(['API_KEY']);
    expect(keyNamesOf({ identity: '4'.repeat(64), name: 'b', command: 'x', where: harness('b') })).toEqual([]);
  });
});

describe('listServers', () => {
  const found: readonly FoundServer[] = [
    {
      identity: '1'.repeat(64),
      name: 'github',
      command: 'npx',
      args: ['gh-mcp'],
      env: { GH_KEY: fakeKey() },
      where: harness('github'),
    },
    {
      identity: '1'.repeat(64),
      name: 'gh',
      command: 'npx',
      args: ['gh-mcp'],
      where: harness('gh', '~/.codex/config.toml', 'codex'),
    },
    { identity: '2'.repeat(64), name: 'grafana', url: 'https://g.test/mcp/', where: repo('infra/.mcp.json', 'infra') },
    { identity: '2'.repeat(64), name: 'grafana', url: 'https://G.test/mcp', where: repo('infra/.mcp.json', 'infra') },
    { identity: '3'.repeat(64), name: 'broken', where: harness('broken') },
    { identity: '1'.repeat(64), name: 'github', command: 'npx', args: ['gh-mcp'], where: harness('github') },
  ];
  const rows = listServers(found);

  test('the same command or address is one row, with every name and place it was found', () => {
    expect(rows.map(row => row.name)).toEqual(['github', 'grafana']);
    expect(rows[0]?.otherNames).toEqual(['gh']);
    expect(rows[0]?.foundIn.map(w => w.file)).toEqual(['~/.claude.json', '~/.codex/config.toml']);
    expect(rows[1]?.foundIn).toHaveLength(1);
  });
  test('a server with neither command nor address is left out', () => {
    expect(rows.some(row => row.name === 'broken')).toBe(false);
  });
  test('kind and target say what runs or where, and nothing else', () => {
    expect(rows[0]).toMatchObject({ kind: 'command', target: 'npx' });
    expect(rows[1]).toMatchObject({ kind: 'address', target: 'https://g.test' });
  });
  test('a key is named and its file flagged, never its value', () => {
    expect(rows[0]?.keyNames).toEqual(['GH_KEY']);
    expect(keyAlsoIn(rows[0]!)).toEqual(['~/.claude.json']);
    expect(keyAlsoIn(rows[1]!)).toEqual([]);
    expect(JSON.stringify(rows)).not.toContain('FAKE');
  });
  test('a repo-only server stays in its repo; anything a harness has is global', () => {
    expect(rows.map(row => row.suggestedLayer)).toEqual(['global', 'repo']);
    expect(suggestedLayer([{ ...repo('a', 'r'), keyInFile: false }])).toBe('repo');
  });
  test('rows satisfy the wire schema and ids are stable and distinct', () => {
    for (const row of rows) expect(McpListRowSchema.safeParse(row).success).toBe(true);
    expect(new Set(rows.map(row => row.id)).size).toBe(rows.length);
    expect(listServers(found).map(row => row.id)).toEqual(rows.map(row => row.id));
    expect(rows[0]?.id).toBe('1'.repeat(64));
  });
});
