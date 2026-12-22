import { describe, expect, test } from 'bun:test';
import type { LaunchSpec } from '@ferretry/core-ferrets/contract';
import type { RootHandle } from '@ferretry/kernel/contract';
import { MAX_HOME_DOCUMENT_BYTES } from '../../../daemon/lib/harness/claude-json.ts';
import { fenced, requirePrivateChain, writeHomeFiles } from '../../../daemon/lib/harness/home-files.ts';
import { HOME_FILES } from '../../../daemon/lib/harness/launch.ts';
import { SEND_NOW_KEYBINDINGS } from '../../../daemon/lib/harness/send-now.ts';

const spec = { ferret: 'f1', folder: '/work', instructions: [], parts: [] } as unknown as LaunchSpec;
const inputs = { permissionMode: 'auto' as const, settings: new Map(), hooks: new Map() };

/** A home as the root serves it, played: what was there, and what was written. */
function homeWith(existing?: { kind: 'file' | 'directory'; size: number; text?: string }) {
  const written = new Map<string, string>();
  const home = {
    resolve: (name: string) => ({ ok: true, value: `/home/f1/${name}` }),
    stat: async () => existing,
    readText: async () => existing?.text ?? '',
    writeText: async (path: string, content: string) => {
      written.set(path.slice('/home/f1/'.length), content);
    },
  } as unknown as RootHandle;
  return { home, written };
}

/** A home whose files are named: a string is a file with that text, an object is what `stat` says of it. */
function homeOf(files: Record<string, string | { kind: 'file' | 'directory' }>) {
  const written = new Map<string, string>();
  const nameOf = (path: string): string => path.slice('/home/f1/'.length);
  const home = {
    resolve: (name: string) => ({ ok: true, value: `/home/f1/${name}` }),
    stat: async (path: string) => {
      const file = files[nameOf(path)];
      if (file === undefined) return undefined;
      return typeof file === 'string' ? { kind: 'file', size: file.length } : { ...file, size: 0 };
    },
    readText: async (path: string) => {
      const file = files[nameOf(path)];
      return typeof file === 'string' ? file : '';
    },
    writeText: async (path: string, content: string) => {
      written.set(nameOf(path), content);
    },
  } as unknown as RootHandle;
  return { home, written };
}

const write = async (home: RootHandle) =>
  await writeHomeFiles(home, { spec, inputs, version: '2.1.300', fyCommand: 'fy' });

describe("the files of a Claude ferret's home", () => {
  test('writes the six documents into a fresh home, in order, and says which', async () => {
    const { home, written } = homeWith();
    const files = await write(home);
    const names = [
      HOME_FILES.memory,
      HOME_FILES.settings,
      HOME_FILES.overlay,
      HOME_FILES.claudeJson,
      HOME_FILES.mcp,
      HOME_FILES.keybindings,
    ];
    expect([...written.keys()]).toEqual(names);
    expect(files.map(String)).toEqual(names.map(name => `/home/f1/${name}`));
  });

  test('writes the whole pinned keybindings.json into a home that has none, and rewrites a file that is only ours', async () => {
    const fresh = homeOf({});
    await write(fresh.home);
    expect(fresh.written.get(HOME_FILES.keybindings)).toBe(SEND_NOW_KEYBINDINGS);

    const ours = homeOf({ [HOME_FILES.keybindings]: SEND_NOW_KEYBINDINGS });
    await write(ours.home);
    expect(ours.written.get(HOME_FILES.keybindings)).toBe(SEND_NOW_KEYBINDINGS);
  });

  test("merges ONLY the send-now chord into a home's own keybindings.json, keeping every other key", async () => {
    const own = {
      $schema: 'https://example.invalid/keybindings.json',
      bindings: [
        { context: 'Chat', bindings: { 'ctrl+k': 'chat:kill', 'ctrl+x ctrl+s': null } },
        { context: 'Global', bindings: { 'ctrl+t': 'app:todos' } },
      ],
    };
    const { home, written } = homeOf({ [HOME_FILES.keybindings]: JSON.stringify(own) });
    await write(home);

    expect(JSON.parse(written.get(HOME_FILES.keybindings) ?? '{}')).toEqual({
      $schema: 'https://example.invalid/keybindings.json',
      bindings: [
        { context: 'Chat', bindings: { 'ctrl+k': 'chat:kill', 'ctrl+x ctrl+s': 'chat:sendNow' } },
        { context: 'Global', bindings: { 'ctrl+t': 'app:todos' } },
      ],
    });
  });

  test('adds a Chat block to a keybindings.json that has none, and keeps the blocks it has', async () => {
    const own = { bindings: [{ context: 'Global', bindings: { 'ctrl+t': 'app:todos' } }] };
    const { home, written } = homeOf({ [HOME_FILES.keybindings]: JSON.stringify(own) });
    await write(home);

    expect(JSON.parse(written.get(HOME_FILES.keybindings) ?? '{}')).toEqual({
      bindings: [
        { context: 'Global', bindings: { 'ctrl+t': 'app:todos' } },
        { context: 'Chat', bindings: { 'ctrl+x ctrl+s': 'chat:sendNow' } },
      ],
    });
  });

  test('adds the bindings list to a document that has none, and leaves a file it cannot read as it is', async () => {
    const bare = homeOf({ [HOME_FILES.keybindings]: JSON.stringify({ note: 'mine' }) });
    await write(bare.home);
    expect(JSON.parse(bare.written.get(HOME_FILES.keybindings) ?? '{}')).toEqual({
      note: 'mine',
      bindings: [{ context: 'Chat', bindings: { 'ctrl+x ctrl+s': 'chat:sendNow' } }],
    });

    for (const text of [
      'not json {',
      '[1, 2]',
      JSON.stringify({ bindings: 'nope' }),
      JSON.stringify({ bindings: [3] }),
    ]) {
      const odd = homeOf({ [HOME_FILES.keybindings]: text });
      await write(odd.home);
      expect(odd.written.has(HOME_FILES.keybindings)).toBe(false);
    }
  });

  test('leaves a keybindings.json too large to read as it is, and one that is not a file counts as none', async () => {
    const big = homeOf({ [HOME_FILES.keybindings]: 'x'.repeat(MAX_HOME_DOCUMENT_BYTES + 1) });
    await write(big.home);
    expect(big.written.has(HOME_FILES.keybindings)).toBe(false);

    const dir = homeOf({ [HOME_FILES.keybindings]: { kind: 'directory' } });
    await write(dir.home);
    expect(dir.written.get(HOME_FILES.keybindings)).toBe(SEND_NOW_KEYBINDINGS);
  });

  test('something that is not a file at the name of .claude.json is treated as none', async () => {
    const { home, written } = homeWith({ kind: 'directory', size: 0 });
    await write(home);
    expect(written.has(HOME_FILES.claudeJson)).toBe(true);
  });

  test('leaves a .claude.json too large to read as it is', async () => {
    const { home, written } = homeWith({ kind: 'file', size: MAX_HOME_DOCUMENT_BYTES + 1 });
    await write(home);
    expect(written.has(HOME_FILES.claudeJson)).toBe(false);
    expect(written.has(HOME_FILES.mcp)).toBe(true);
  });

  test("merges into the .claude.json already there, keeping Claude's own keys", async () => {
    const text = JSON.stringify({ kept: 'by Claude' });
    const { home, written } = homeWith({ kind: 'file', size: text.length, text });
    await write(home);
    expect(JSON.parse(written.get(HOME_FILES.claudeJson) ?? '{}')).toMatchObject({ kept: 'by Claude' });
  });

  test("refuses the launch, in the kernel's words, when the folders above the home are not private", async () => {
    const checking = (verdict: unknown) =>
      ({
        resolve: () => ({ ok: true, value: '/home/f1' }),
        checkPrivateChain: async () => verdict,
      }) as unknown as RootHandle;
    await requirePrivateChain(checking({ ok: true }));
    await expect(requirePrivateChain(checking({ ok: false, error: { reason: 'writable by group' } }))).rejects.toThrow(
      'the ferret was not started: writable by group',
    );
  });

  test('refuses a name the home does not serve', () => {
    expect(() => fenced({ ok: false, error: 'outside' } as never)).toThrow('the home refused a file: outside');
  });
});
