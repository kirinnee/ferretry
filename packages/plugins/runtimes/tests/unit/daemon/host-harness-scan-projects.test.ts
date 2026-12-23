import { describe, expect, it } from 'bun:test';
import { claudeRuntimesKit } from '../../../../claude-code/daemon/lib/runtimes-kit/index.ts';
import { codexRuntimesKit } from '../../../../codex/daemon/lib/runtimes-kit/index.ts';
import { fakeLogins } from '@ferretry/plugin-logins/contract/testing';
import { HostHarnessScanner } from '../../../daemon/adapters/host-harness-scan.ts';
import type { HostEntry, HostFiles } from '../../../daemon/adapters/ports.ts';

const IMPORT_KITS = new Map([
  ['claude', claudeRuntimesKit],
  ['codex', codexRuntimesKit],
] as const);

const CLAUDE_JSON = JSON.stringify({
  projects: { '/work/served': {}, '/work/served-without': {}, '/work/unserved': {}, '/work/odd-kind': {} },
});

/** A host where only some project folders are served: the rest refuse, as a folder outside every kernel root does. */
const scanWith = async () => {
  const lstatted: string[] = [];
  const read: string[] = [];
  const file = (size: number): HostEntry => ({ kind: 'file', size });
  const files: HostFiles = {
    readText: async path => {
      read.push(path);
      return path === '/home/.claude.json' ? CLAUDE_JSON : undefined;
    },
    readBytes: async path => {
      read.push(path);
      return undefined;
    },
    stat: async path => (path === '/home/.claude.json' ? file(CLAUDE_JSON.length) : undefined),
    lstat: async path => {
      lstatted.push(path);
      if (path === '/home/.claude.json') return file(CLAUDE_JSON.length);
      if (path === '/work/served/CLAUDE.md') return file(10);
      if (path === '/work/odd-kind/CLAUDE.md') return { kind: 'directory', size: 0 };
      if (path.startsWith('/work/served-without/')) return undefined;
      if (path.startsWith('/work/')) throw new Error(`${path} is outside the folders Runtimes may read`);
      return undefined;
    },
    list: async () => undefined,
  };
  const scanner = new HostHarnessScanner({
    kits: () => IMPORT_KITS,
    userHome: '/home',
    files,
    commands: { resolve: () => undefined },
    logins: fakeLogins([]),
    maxDocumentBytes: 4096,
  });
  return { scans: await scanner.scan(), lstatted, read };
};

describe('project instructions hints', () => {
  it('lists each project folder with an instructions file seen, or one that could not be looked at', async () => {
    const { scans } = await scanWith();

    expect(scans[0]?.projectInstructions).toEqual([
      { path: '/work/served', file: 'CLAUDE.md', verified: true },
      { path: '/work/unserved', file: 'CLAUDE.md', verified: false },
    ]);
  });

  it('only ever looks at the one file by name, and reads nothing inside a project', async () => {
    const { lstatted, read } = await scanWith();

    expect(lstatted.filter(path => path.startsWith('/work/')).every(path => path.endsWith('/CLAUDE.md'))).toBe(true);
    expect(read.some(path => path.startsWith('/work/'))).toBe(false);
  });

  it('gives Codex no project hints', async () => {
    const { scans } = await scanWith();

    expect(scans[1]?.projectInstructions).toBeUndefined();
  });
});

describe('files an import leaves in the home', () => {
  const scan = async (folders: Readonly<Record<string, readonly string[]>>, linked: readonly string[] = []) => {
    const opened: string[] = [];
    const files: HostFiles = {
      readText: async path => {
        opened.push(path);
        return undefined;
      },
      readBytes: async () => undefined,
      stat: async () => undefined,
      lstat: async path => {
        if (linked.includes(path)) return { kind: 'link', size: 0 };
        if (Object.hasOwn(folders, path) || path === '/home/.claude') return { kind: 'directory', size: 0 };
        return path.endsWith('.md') && !path.includes('CLAUDE') ? { kind: 'file', size: 9 } : undefined;
      },
      list: async path => folders[path],
    };
    const scanner = new HostHarnessScanner({
      kits: () => IMPORT_KITS,
      userHome: '/home',
      files,
      commands: { resolve: () => undefined },
      logins: fakeLogins([]),
      maxDocumentBytes: 4096,
    });
    return { left: (await scanner.scan())[0]?.leftBehind?.map(({ what }) => what), opened };
  };

  it('counts files at any depth, and neither a folder that looks like one nor a link that cannot be one', async () => {
    const { left } = await scan(
      {
        '/home/.claude/commands': ['a', 'folder.md', 'logo.png', 'ship.md'],
        '/home/.claude/commands/a': ['b'],
        '/home/.claude/commands/a/b': ['deep.md'],
        '/home/.claude/commands/folder.md': [],
        '/home/.claude/agents': [],
      },
      ['/home/.claude/commands/logo.png'],
    );
    expect(left).toEqual(['Your own commands (2)']);
  });

  it.each([
    ['a file', 'ship.md'],
    ['a folder', 'git'],
  ])('a folder that holds only a link to %s is named without a number, never as empty', async (_what, name) => {
    const { left } = await scan({ '/home/.claude/commands': [name], '/home/.claude/agents': [] }, [
      `/home/.claude/commands/${name}`,
    ]);
    expect(left).toEqual(['Your own commands']);
  });

  it('gives a huge folder no number instead of holding up the scan', async () => {
    const { left } = await scan({
      '/home/.claude/commands': Array.from({ length: 2_001 }, (_, index) => `c${String(index)}.md`),
      '/home/.claude/agents': [],
    });
    expect(left).toEqual(['Your own commands']);
  });

  it('counts the .md files of the folder and its subfolders by name, and opens none', async () => {
    const { left, opened } = await scan({
      '/home/.claude/commands': ['ship.md', 'notes.txt', 'git'],
      '/home/.claude/commands/git': ['sync.md', 'tidy.md'],
      '/home/.claude/agents': [],
    });
    expect(left).toEqual(['Your own commands (3)']);
    expect(opened.some(path => path.includes('/commands'))).toBe(false);
  });

  it('names a folder that is a link without a count, and never follows it', async () => {
    const { left } = await scan({}, ['/home/.claude/agents']);
    expect(left).toEqual(['Helper agents']);
  });
});

describe('MCP commands the scan may not look at', () => {
  const claudeJson = JSON.stringify({
    mcpServers: {
      outside: { command: '/opt/tools/outside-mcp' },
      inside: { command: '/home/bin/inside-mcp' },
      gone: { command: '/home/bin/gone-mcp' },
    },
  });
  const scan = async () => {
    const files: HostFiles = {
      readText: async path => (path === '/home/.claude.json' ? claudeJson : undefined),
      readBytes: async () => undefined,
      stat: async path => {
        if (path === '/home/.claude.json') return { kind: 'file', size: claudeJson.length };
        if (path === '/home/bin/inside-mcp') return { kind: 'file', size: 10 };
        if (path.startsWith('/opt/')) throw new Error(`${path} is outside the folders Runtimes may read`);
        return undefined;
      },
      lstat: async path => (path === '/home/.claude.json' ? { kind: 'file', size: claudeJson.length } : undefined),
      list: async () => undefined,
    };
    return await new HostHarnessScanner({
      kits: () => IMPORT_KITS,
      userHome: '/home',
      files,
      commands: { resolve: () => undefined },
      logins: fakeLogins([]),
      maxDocumentBytes: 4096,
    }).scan();
  };

  it('should finish the scan of both harnesses and leave the refused command neither missing nor found', async () => {
    const scans = await scan();

    expect(scans.map(one => one.harness)).toEqual(['claude', 'codex']);
    expect(scans[0]?.missingCommands).toEqual(['/home/bin/gone-mcp']);
  });

  it('should say the refused command was not checked, without a path outside the readable folders being read', async () => {
    const scans = await scan();

    expect(scans[0]?.problems).toEqual([
      'Could not check whether the MCP command /opt/tools/outside-mcp exists, because it is outside the folders Ferretry may read.',
    ]);
    expect(scans[1]?.problems).toEqual([]);
  });
});
