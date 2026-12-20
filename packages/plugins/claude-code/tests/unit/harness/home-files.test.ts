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

  test('pins the send-now chord in keybindings.json, rewritten whole on every launch (never merged)', async () => {
    const { home, written } = homeWith({ kind: 'file', size: 12, text: '{"bindings":[]}' });
    await write(home);
    expect(written.get(HOME_FILES.keybindings)).toBe(SEND_NOW_KEYBINDINGS);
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
