import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AskConflictError, type AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { checkNoticeWords, StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { diskRoot } from '@ferretry/kernel/testing';
import { AsksRepoFiles } from '../../daemon/adapters/repo-files-asks.ts';
import { RootRepoFilesReader } from '../../daemon/adapters/repo-files-reader.ts';
import { McpDocumentUnreadable } from '../../daemon/lib/inventory/service.ts';
import { repoFilesAskWords } from '../../daemon/lib/repo-files/service.ts';

/** The adapters of the repository-files approval, on a real folder and the real asks store (docs/repo-trust.md). */

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

async function repo() {
  const parent = await mkdtemp(join(tmpdir(), 'fy-repo-files-'));
  parents.push(parent);
  const { root, folder } = await diskRoot(parent);
  // The main checkout of a linked worktree: another folder, read through a root of its own.
  const mainParent = await mkdtemp(join(tmpdir(), 'fy-repo-files-main-'));
  parents.push(mainParent);
  const main = await diskRoot(mainParent);
  const reader = new RootRepoFilesReader(
    () => ({ root, base: folder }),
    at => {
      if (at !== main.folder) throw new Error(`no root for ${at}`);
      return main.root;
    },
  );
  return { parent, folder, reader, main: main.folder };
}

describe('RootRepoFilesReader.json', () => {
  test('reads a settings file, and a file that is not there or is empty is nothing', async () => {
    const { folder, reader } = await repo();
    await mkdir(join(folder, '.claude'));
    await writeFile(join(folder, '.claude/settings.json'), '{"env":{"A":"1"}}');
    await writeFile(join(folder, '.claude/settings.local.json'), '  \n');
    expect(await reader.json('f1', folder, '.claude/settings.json')).toEqual({ env: { A: '1' } });
    expect(await reader.json('f1', folder, '.claude/settings.local.json')).toBeNull();
    expect(await reader.json('f1', folder, '.claude/nothing.json')).toBeNull();
  });

  test('a file the harness would read and Ferretry cannot is refused by name, never read as empty', async () => {
    const { folder, parent, reader } = await repo();
    await mkdir(join(folder, '.claude'));
    await writeFile(join(folder, '.claude/settings.json'), '{not json');
    await expect(reader.json('f1', folder, '.claude/settings.json')).rejects.toThrow('is not valid JSON');
    await writeFile(join(parent, 'elsewhere.json'), '{"hooks":{}}');
    await symlink(join(parent, 'elsewhere.json'), join(folder, '.claude/settings.local.json'));
    await expect(reader.json('f1', folder, '.claude/settings.local.json')).rejects.toThrow('is a link');
    await mkdir(join(folder, '.claude/folder.json'));
    await expect(reader.json('f1', folder, '.claude/folder.json')).rejects.toThrow('not a regular file');
    await writeFile(join(folder, '.claude/big.json'), `{"a":"${'x'.repeat(1024 * 1024)}"}`);
    await expect(reader.json('f1', folder, '.claude/big.json')).rejects.toThrow('too large');
  });

  test('a folder outside the ferret’s own is refused', async () => {
    const { folder, reader } = await repo();
    await expect(reader.json('f1', '/somewhere/else', '.claude/settings.json')).rejects.toBeInstanceOf(
      McpDocumentUnreadable,
    );
    await expect(reader.json('f1', folder, '../escape.json')).rejects.toBeInstanceOf(McpDocumentUnreadable);
  });

  test('a ferret working in a subfolder of its root reads that subfolder’s files', async () => {
    const { folder, reader } = await repo();
    await mkdir(join(folder, 'sub/.claude'), { recursive: true });
    await writeFile(join(folder, 'sub/.claude/settings.json'), '{"apiKeyHelper":"./k.sh"}');
    expect(await reader.json('f1', join(folder, 'sub'), '.claude/settings.json')).toEqual({ apiKeyHelper: './k.sh' });
  });
});

describe('RootRepoFilesReader — the main checkout and the files a command names', () => {
  test('reads the main checkout’s two settings names, and nothing else outside the ferret’s folder', async () => {
    const { folder, main, reader } = await repo();
    await mkdir(join(main, '.claude'));
    await writeFile(join(main, '.claude/settings.local.json'), '{"env":{"FROM":"main"}}');
    expect(await reader.json('f1', folder, '.claude/settings.local.json', main)).toEqual({ env: { FROM: 'main' } });
    expect(await reader.json('f1', folder, '.claude/settings.json', main)).toBeNull();
    await expect(reader.json('f1', folder, '.claude/anything.json', main)).rejects.toThrow('not a settings file');
    await expect(reader.json('f1', folder, '../x', main)).rejects.toThrow('not a settings file');
    // A link in the main checkout is refused as it is anywhere.
    await rm(join(main, '.claude/settings.local.json'));
    await symlink(join(folder, 'x'), join(main, '.claude/settings.local.json'));
    await expect(reader.json('f1', folder, '.claude/settings.local.json', main)).rejects.toThrow('is a link');
  });

  test('file reads a plain file of the folder, null when it is not there, and refuses a link, a big file and a path with a step in it', async () => {
    const { folder, parent, reader } = await repo();
    await mkdir(join(folder, 'scripts'));
    await writeFile(join(folder, 'scripts/a.sh'), 'echo hi');
    expect(await reader.file('f1', folder, 'scripts/a.sh')).toBe('echo hi');
    expect(await reader.file('f1', folder, 'scripts/none.sh')).toBeNull();
    await writeFile(join(parent, 'real.sh'), 'x');
    await symlink(join(parent, 'real.sh'), join(folder, 'scripts/linked.sh'));
    await expect(reader.file('f1', folder, 'scripts/linked.sh')).rejects.toThrow('is a link');
    await writeFile(join(folder, 'scripts/big.sh'), 'x'.repeat(1024 * 1024 + 1));
    await expect(reader.file('f1', folder, 'scripts/big.sh')).rejects.toThrow('too large');
    for (const bad of ['/etc/passwd', '../x', 'a/../b', './a', 'a//b', ''])
      await expect(reader.file('f1', folder, bad)).rejects.toBeInstanceOf(McpDocumentUnreadable);
    await expect(reader.file('f1', '/somewhere/else', 'a.sh')).rejects.toBeInstanceOf(McpDocumentUnreadable);
  });
});

describe('RootRepoFilesReader.rules', () => {
  test('lists the rule files in order, whole, and ignores a file Codex ignores', async () => {
    const { folder, reader } = await repo();
    expect(await reader.rules('f1', folder)).toEqual([]);
    await mkdir(join(folder, '.codex/rules'), { recursive: true });
    await writeFile(join(folder, '.codex/rules/b.rules'), 'prefix_rule(pattern=["b"], decision="allow")');
    await writeFile(join(folder, '.codex/rules/a.rules'), 'prefix_rule(pattern=["a"], decision="allow")');
    await writeFile(join(folder, '.codex/rules/notes.txt'), 'ignored');
    expect(await reader.rules('f1', folder)).toEqual([
      { name: 'a.rules', text: 'prefix_rule(pattern=["a"], decision="allow")' },
      { name: 'b.rules', text: 'prefix_rule(pattern=["b"], decision="allow")' },
    ]);
  });

  test('a rules folder or file that is a link, not a folder, or too many, is refused', async () => {
    const { folder, parent, reader } = await repo();
    await mkdir(join(folder, '.codex'));
    await writeFile(join(folder, '.codex/rules'), 'not a folder');
    await expect(reader.rules('f1', folder)).rejects.toThrow('is not a folder');
    await rm(join(folder, '.codex/rules'));
    await mkdir(join(parent, 'other'));
    await symlink(join(parent, 'other'), join(folder, '.codex/rules'));
    await expect(reader.rules('f1', folder)).rejects.toThrow('is a link');
    await rm(join(folder, '.codex/rules'));
    await mkdir(join(folder, '.codex/rules'));
    await writeFile(join(parent, 'real.rules'), 'x');
    await symlink(join(parent, 'real.rules'), join(folder, '.codex/rules/linked.rules'));
    await expect(reader.rules('f1', folder)).rejects.toThrow('is a link');
    await rm(join(folder, '.codex/rules/linked.rules'));
    for (let at = 0; at < 257; at += 1) await writeFile(join(folder, `.codex/rules/r${at}.rules`), '');
    await expect(reader.rules('f1', folder)).rejects.toThrow('too many rule files');
    await expect(reader.rules('f1', '/somewhere/else')).rejects.toBeInstanceOf(McpDocumentUnreadable);
  });
});

describe('AsksRepoFiles', () => {
  const request = {
    key: 'claude\ngithub.com/o/r\nabc',
    ferret: 'ferret-1',
    title: 'Approve the commands of r',
    why: 'it would run something',
    context: '- .claude/settings.json › hooks: echo',
    howToResolve: 'Open the panel',
  };

  test('raises ONE ask per repository and digest about the ferret, and closes it with the daemon’s words', async () => {
    const store = new StubAsksV2Store();
    const adapter = new AsksRepoFiles(() => store.view('mcp'));
    const id = await adapter.raise(request);
    expect(id).toBeDefined();
    expect(await adapter.raise(request)).toBe(id);
    const shown = await store.view('mcp').show(id as never);
    expect(shown).toMatchObject({ about: { kind: 'ferret', ref: 'ferret-1' }, raisedBy: 'daemon' });
    expect(shown?.raiseKey).toMatch(/^mcp\.repo-files:[0-9a-f]{24}$/u);
    await adapter.close(id as string, 'Approved.');
    await adapter.close('not an id', 'x');
    expect((await store.view('mcp').show(id as never))?.state).not.toBe('open');
  });

  test('open: an open ask waits for the person; a closed, put-off or gone one does not; an unreadable one is unknown', async () => {
    const store = new StubAsksV2Store();
    const adapter = new AsksRepoFiles(() => store.view('mcp'));
    const id = (await adapter.raise(request)) as string;
    expect(await adapter.open(id)).toBe('open');
    await adapter.close(id, 'Approved.');
    expect(await adapter.open(id)).toBe('closed');
    const shows = (found: unknown) => new AsksRepoFiles(() => ({ show: async () => found }) as never);
    expect(await shows({ state: 'open', waiting: 'snoozed' }).open('A1')).toBe('later');
    expect(await shows({ state: 'dismissed', waiting: 'nobody' }).open('A1')).toBe('closed');
    expect(await shows(undefined).open('A1')).toBe('closed');
    const broken = new AsksRepoFiles(() => ({ show: async () => Promise.reject(new Error('down')) }) as never);
    expect(await broken.open('A1')).toBeUndefined();
    expect(await adapter.open('not an id')).toBeUndefined();
    expect(await new AsksRepoFiles(() => undefined).open('A1')).toBeUndefined();
  });

  test('a raise that fails is no ask, and a conflict finds the first', async () => {
    const failing = {
      raise: async () => Promise.reject(new Error('down')),
      find: async () => ({ rows: [], next: null }),
      close: async () => undefined,
    };
    expect(await new AsksRepoFiles(() => failing as never).raise(request)).toBeUndefined();
    const conflict = {
      raise: async () => Promise.reject(new AskConflictError('same key')),
      find: async () => ({ rows: [{ id: 'ask_9' }], next: null }),
      close: async () => undefined,
    } as unknown as Pick<AsksApiV2, 'raise' | 'close' | 'find' | 'show'>;
    expect(await new AsksRepoFiles(() => conflict).raise(request)).toBe('ask_9');
    const lost = { ...conflict, find: async () => Promise.reject(new Error('x')) } as unknown as Pick<
      AsksApiV2,
      'raise' | 'close' | 'find' | 'show'
    >;
    expect(await new AsksRepoFiles(() => lost).raise(request)).toBeUndefined();
    const closing = { ...failing, close: async () => Promise.reject(new Error('x')) };
    await new AsksRepoFiles(() => closing as never).close('A1', 'x');
    // Asks off: nothing is raised and nothing closes.
    const off = new AsksRepoFiles(() => undefined);
    expect(await off.raise(request)).toBeUndefined();
    await off.close('ask_1', 'x');
  });
});

describe('Kiro directory documents', () => {
  test('reads JSON and agent Markdown, ignores other suffixes and missing directories', async () => {
    const { folder, reader } = await repo();
    expect(await reader.documents('f1', folder, '.kiro/hooks')).toEqual([]);
    await mkdir(join(folder, '.kiro/agents'), { recursive: true });
    await writeFile(join(folder, '.kiro/agents/build.json'), '{"allowedTools":["shell"]}');
    await writeFile(join(folder, '.kiro/agents/prose.md'), '---\ntools: [shell]\n---\nBuild');
    await writeFile(join(folder, '.kiro/agents/ignored.txt'), 'ignored');
    expect(await reader.documents('f1', folder, '.kiro/agents')).toEqual([
      { file: '.kiro/agents/build.json', document: { allowedTools: ['shell'] } },
      { file: '.kiro/agents/prose.md', document: '---\ntools: [shell]\n---\nBuild' },
    ]);
    await writeFile(join(folder, '.kiro/agents/build.json'), '{broken');
    await expect(reader.documents('f1', folder, '.kiro/agents')).rejects.toThrow('not valid JSON');
  });
  test('refuses linked directories, linked files, nonfolders and oversized directories', async () => {
    const { folder, parent, reader } = await repo();
    await mkdir(join(folder, '.kiro'));
    await symlink(parent, join(folder, '.kiro/hooks'));
    await expect(reader.documents('f1', folder, '.kiro/hooks')).rejects.toThrow('is a link');
    await rm(join(folder, '.kiro/hooks'));
    await writeFile(join(folder, '.kiro/hooks'), 'bad');
    await expect(reader.documents('f1', folder, '.kiro/hooks')).rejects.toThrow('not a folder');
    await rm(join(folder, '.kiro/hooks'));
    await mkdir(join(folder, '.kiro/hooks'));
    await symlink(join(parent, 'outside.json'), join(folder, '.kiro/hooks/link.json'));
    await expect(reader.documents('f1', folder, '.kiro/hooks')).rejects.toThrow('is a link');
    await rm(join(folder, '.kiro/hooks/link.json'));
    for (let i = 0; i < 257; i++) await writeFile(join(folder, '.kiro/hooks/h' + i + '.json'), '{}');
    await expect(reader.documents('f1', folder, '.kiro/hooks')).rejects.toThrow('too many');
  });
});

describe('the words of the ask for a repository’s files', () => {
  test('the longest folder name is cut at a word in the title and whole below; the first line is short and says no word of ours', () => {
    const where = 'a-repository-with-a very-long-folder name-that-goes-on-and-on';
    const entry = { kind: 'hook', file: '.kiro/hooks/a.json', label: 'on start', text: 'echo hi' };
    const words = repoFilesAskWords(
      { state: 'changed', entries: Array.from({ length: 12 }, () => entry) } as never,
      where,
    );
    checkNoticeWords(words);
    expect(words.title).toStartWith('Approve 12 commands in a-repository');
    expect(words.why.split('\n')[0]).toBe(
      'These changed since you approved them. The ferret waits, and starts by itself once you approve.',
    );
    expect(words.why).toContain('`.kiro/hooks/a.json`');
    expect(words.why).toContain(where);
  });
});
