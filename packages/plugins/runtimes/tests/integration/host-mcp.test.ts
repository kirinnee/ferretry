/**
 * The host's own MCP server tables, read against a real filesystem. Every path is inside a temporary directory this test
 * made and stands in for a person's home; every value is a placeholder.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { HostMcpTable, RuntimesHarnessKit } from '../../contract/index.ts';
import { readHostMcpTables } from '../../daemon/adapters/host-mcp.ts';
import { nodeHostFiles } from './support/node-host.ts';

/** Where each harness keeps its servers, as its own kit says it (only the part read here). */
const kit = (mcpImport: Partial<NonNullable<RuntimesHarnessKit['mcpImport']>>): RuntimesHarnessKit =>
  ({ mcpImport }) as unknown as RuntimesHarnessKit;
const KITS = new Map([
  ['claude', kit({ document: 'mcp', format: 'json', file: '.claude.json', table: 'mcpServers' })],
  ['codex', kit({ document: 'settings', format: 'toml', file: 'config.toml', table: 'mcp_servers' })],
] as const);
const PLACEHOLDER = ['placeholder', 'value', 'one'].join('-');
const CLAUDE = JSON.stringify({
  mcpServers: { web: { command: 'npx', env: { A: PLACEHOLDER } } },
  oauthAccount: { emailAddress: 'person@example.test' },
  projects: { '/x': { history: [PLACEHOLDER] } },
});
const CODEX = `model = "not-for-you"\n[mcp_servers.tool]\ncommand = "tool"\n`;

const created: string[] = [];
afterEach(async () => {
  for (const dir of created.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function home(files: Readonly<Record<string, string>> = {}): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'fy-host-mcp-'));
  created.push(dir);
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
    await writeFile(path.join(dir, name), content);
  }
  return dir;
}

const read = async (userHome: string, maxBytes = 1024 * 1024) =>
  await readHostMcpTables({ files: nodeHostFiles, userHome, maxBytes }, KITS);

describe('the host’s own MCP server tables', () => {
  test('answers the server table of each file and no other key, and writes nothing', async () => {
    const user = await home({ '.claude.json': CLAUDE, '.codex/config.toml': CODEX });

    const actual = await read(user);

    expect(actual).toEqual([
      {
        harness: 'claude',
        file: '~/.claude.json',
        format: 'json',
        servers: { web: { command: 'npx', env: { A: PLACEHOLDER } } },
      },
      { harness: 'codex', file: '~/.codex/config.toml', format: 'toml', servers: { tool: { command: 'tool' } } },
    ]);
    expect(await readFile(path.join(user, '.claude.json'), 'utf8')).toBe(CLAUDE);
  });

  test('leaves out what is not there, and a file with no server table has none', async () => {
    const empty = await home();
    const bare = await home({ '.claude.json': '{}', '.codex/config.toml': '' });

    expect(await read(empty)).toEqual([]);
    expect(await read(bare)).toEqual([
      { harness: 'claude', file: '~/.claude.json', format: 'json' },
      { harness: 'codex', file: '~/.codex/config.toml', format: 'toml' },
    ]);
  });

  const UNREAD: readonly HostMcpTable[] = [
    { harness: 'claude', file: '~/.claude.json', format: 'json', problem: '~/.claude.json could not be read.' },
    {
      harness: 'codex',
      file: '~/.codex/config.toml',
      format: 'toml',
      problem: '~/.codex/config.toml could not be read.',
    },
  ];

  test('a broken file says so by name, with nothing of what it holds', async () => {
    const user = await home({ '.claude.json': `{"${PLACEHOLDER}`, '.codex/config.toml': `= ${PLACEHOLDER}` });

    const actual = await read(user);

    expect(actual).toEqual(UNREAD);
    expect(JSON.stringify(actual)).not.toContain(PLACEHOLDER);
  });

  test('a file that is a link, or a home that is one, is not followed', async () => {
    const elsewhere = await home({ 'claude.json': CLAUDE, 'codex/config.toml': CODEX });
    const user = await home();
    await symlink(path.join(elsewhere, 'claude.json'), path.join(user, '.claude.json'));
    await symlink(path.join(elsewhere, 'codex'), path.join(user, '.codex'));

    expect(await read(user)).toEqual(UNREAD);
  });

  test('a file over the bound, or a folder under its name, is not read', async () => {
    const large = await home({ '.claude.json': CLAUDE, '.codex/config.toml': CODEX });
    const folder = await home();
    await mkdir(path.join(folder, '.claude.json'), { recursive: true });
    await mkdir(path.join(folder, '.codex/config.toml'), { recursive: true });

    expect(await read(large, 16)).toEqual(UNREAD);
    expect(await read(folder)).toEqual(UNREAD);
  });
});
