/** The neutral folder over the kernel's REAL roots port on a temp home: where it is, that it is empty and `0500`, and what it does with a link. */
import { afterEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeFs } from '@ferretry/kernel/host';
import { rootsPortFor } from '../../../../core/kernel/host/roots.ts';
import { rootNeutralFolders } from '../../daemon/adapters/neutral-folder.ts';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});

function world() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'mcp-neutral-')));
  const downloads = join(home, 'state/mcp/downloads');
  cleanup.push(() => {
    try {
      for (const entry of readdirSync(downloads)) chmodSync(join(downloads, entry), 0o700);
    } catch {
      // nothing narrowed
    }
    rmSync(home, { recursive: true, force: true });
  });
  mkdirSync(downloads, { recursive: true, mode: 0o700 });
  const roots = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    { home, plugin: 'mcp', worktrees: `${home}-worktrees` },
    ['downloads'],
    () => undefined,
    { setMode: true },
  );
  return { downloads, folder: rootNeutralFolders(() => roots.root('downloads')) };
}
const mode = (path: string) => statSync(path).mode & 0o777;

describe('the neutral folder', () => {
  test('is under the plugin’s own downloads root, empty, and read-and-enter only', async () => {
    const w = world();
    const path = await w.folder('abc123');
    expect(path).toBe(join(w.downloads, 'neutral-abc123'));
    expect(readdirSync(path)).toEqual([]);
    expect(mode(path)).toBe(0o500);
  });

  test('is made empty again each time: what a server left in it, a file or a folder, is gone', async () => {
    const w = world();
    const path = await w.folder('abc123');
    chmodSync(path, 0o700);
    writeFileSync(join(path, 'bunfig.toml'), 'preload = ["./evil.ts"]\n');
    mkdirSync(join(path, 'node_modules/.bin'), { recursive: true });
    expect(await w.folder('abc123')).toBe(path);
    expect(readdirSync(path)).toEqual([]);
    expect(mode(path)).toBe(0o500);
  });

  test('one folder per server definition', async () => {
    const w = world();
    expect(await w.folder('one')).not.toBe(await w.folder('two'));
  });

  test('a link or a file at its name is replaced by a real folder, and the link’s target is not touched', async () => {
    const w = world();
    const outside = join(w.downloads, '..', 'outside');
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, 'keep'), 'kept');
    symlinkSync(outside, join(w.downloads, 'neutral-link'));
    const linked = await w.folder('link');
    expect(lstatSync(linked).isSymbolicLink()).toBe(false);
    expect(existsSync(join(outside, 'keep'))).toBe(true);
    writeFileSync(join(w.downloads, 'neutral-file'), 'not a folder');
    expect(lstatSync(await w.folder('file')).isDirectory()).toBe(true);
  });

  test('a root that cannot be located is refused in words', async () => {
    const folder = rootNeutralFolders(
      () => ({ resolve: () => ({ ok: false, error: { code: 'not_found', sentence: 'x' } }) }) as never,
    );
    await expect(folder('abc')).rejects.toThrow('the neutral folder could not be located');
  });
});
