import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { nodeFs } from '../../../host/adapters/node-fs.ts';
import { rootsPortFor } from '../../../host/roots.ts';
import { loadDescriptorCalls } from '../../../host/adapters/pinned/descriptor-calls.ts';
import { loadProcessBracket } from '../../../host/adapters/pinned/descriptor-bracket.ts';

const cleanup: string[] = [];
afterEach(async () => {
  for (const folder of cleanup.splice(0)) await rm(folder, { recursive: true, force: true });
});

const NAMES = ['one', 'a/two', 'a/three', 'b/four'];

interface Variant {
  /** Read as another device, asked on every look: a mount that arrives while the walk runs. */
  readonly arrived?: (path: string) => boolean;
  /** The host without an exclusive rename. */
  readonly noExclusiveRename?: true;
}

async function fixture(descriptorPath: boolean, foreign?: string, extra = 0, variant: Variant = {}) {
  const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-remove-resumed-`));
  cleanup.push(parent);
  const home = `${parent}/home`,
    worktrees = `${parent}/worktrees`;
  await mkdir(home, { mode: 0o700 });
  await mkdir(`${worktrees}/tree/a`, { recursive: true, mode: 0o700 });
  await mkdir(`${worktrees}/tree/b`, { recursive: true, mode: 0o700 });
  for (const name of NAMES) await writeFile(`${worktrees}/tree/${name}`, name);
  // Past the pre-pass's reach: folder `a` holds many names, and folder `z` sorts after all of them.
  if (extra > 0) {
    await mkdir(`${worktrees}/tree/z`, { mode: 0o700 });
    await writeFile(`${worktrees}/tree/z/last`, 'x');
    for (let at = 0; at < extra; at++) await writeFile(`${worktrees}/tree/a/f${String(at).padStart(5, '0')}`, 'x');
  }
  const base = nodeFs(
    () => crypto.randomUUID(),
    descriptorPath
      ? {}
      : {
          descriptorFolder: '/nonexistent-descriptor-folder',
          descriptorCalls: loadDescriptorCalls,
          bracket: loadProcessBracket,
        },
  );
  // A folder that reads as another device (a mount that appeared inside the tree).
  const fs = {
    ...base,
    identity: async (path: string) => {
      const found = await base.identity(path);
      const mounted = (foreign !== undefined && path.endsWith(foreign)) || (variant.arrived?.(path) ?? false);
      return found !== undefined && mounted ? { ...found, device: found.device + 1n } : found;
    },
    ...(variant.noExclusiveRename
      ? {
          openDirectory: async (path: string) =>
            Object.assign(await base.openDirectory(path), { renameNoReplace: undefined }),
        }
      : {}),
  };
  const root = rootsPortFor(fs, { home, worktrees, plugin: 'ferrets' }, ['worktrees'], () => undefined).root(
    'worktrees',
  );
  const found = root.resolve('tree');
  if (!found.ok) throw new Error('bad fixture path');
  const identity = await root.fileIdentity(found.value);
  if (identity === undefined) throw new Error('missing fixture identity');
  const vetoed: string[] = [];
  const remove = async (resumed: boolean) =>
    await root.remove(found.value, {
      expectedIdentity: identity,
      beforeDelete: async relative => void vetoed.push(relative ?? ''),
      ...(resumed ? { resumed: true as const } : {}),
    });
  const move = async (permit: () => void) => {
    const to = root.resolve('.fy-remove-moved');
    if (!to.ok) throw new Error('bad fixture path');
    await root.quarantineRename!(found.value, to.value, identity, undefined, undefined, permit);
  };
  const removeWith = async (options: {
    onlyIfEmpty?: boolean;
    permit?: () => void;
    beforeDelete?: (relative?: string) => Promise<void>;
  }) => await root.remove(found.value, { expectedIdentity: identity, ...options });
  return { remove, removeWith, move, vetoed, tree: `${worktrees}/tree`, moved: `${worktrees}/.fy-remove-moved` };
}

for (const descriptorPath of [true, false]) {
  test.skipIf(process.platform !== 'linux')(
    `a resumed identity-bound removal still vetoes every delete and removes the tree (descriptor path ${descriptorPath})`,
    async () => {
      const f = await fixture(descriptorPath);
      await f.remove(true);
      expect(existsSync(f.tree)).toBe(false);
      expect(f.vetoed.sort()).toEqual(['', 'a', 'a/three', 'a/two', 'b', 'b/four', 'one']);
    },
  );
}

for (const resumed of [false, true]) {
  test.skipIf(process.platform !== 'linux')(
    `a folder on another device refuses the whole ${resumed ? 'resumed' : 'first'} walk before anything is unlinked`,
    async () => {
      const f = await fixture(true, '/b');
      await expect(f.remove(resumed)).rejects.toThrow();
      expect(f.vetoed).toEqual([]);
      for (const name of NAMES) expect(existsSync(`${f.tree}/${name}`)).toBe(true);
    },
  );
}

for (const descriptorPath of [true, false]) {
  test.skipIf(process.platform !== 'linux')(
    `a resumed removal of a tree longer than the pre-pass reaches still removes every name (descriptor path ${descriptorPath})`,
    async () => {
      const f = await fixture(descriptorPath, undefined, 1500);
      await f.remove(true);
      expect(existsSync(f.tree)).toBe(false);
      expect(f.vetoed).toHaveLength(1500 + 4 + 1 + 3 + 1);
    },
  );
}

for (const resumed of [false, true]) {
  test.skipIf(process.platform !== 'linux')(
    `the device pre-pass covers the whole tree: a far folder on another device refuses the ${resumed ? 'resumed' : 'first'} walk with nothing unlinked`,
    async () => {
      const f = await fixture(true, '/z', 1500);
      await expect(f.remove(resumed)).rejects.toThrow();
      expect(f.vetoed).toEqual([]);
      expect(existsSync(`${f.tree}/z/last`)).toBe(true);
    },
  );
}

const FILES_AND_FOLDERS = ['', 'a', 'b', ...NAMES];
const left = (tree: string) => FILES_AND_FOLDERS.filter(name => existsSync(`${tree}/${name}`)).length;

for (const descriptorPath of [true, false]) {
  test.skipIf(process.platform !== 'linux')(
    `a permission withdrawn after any number of deletes stops at exactly that many (descriptor path ${descriptorPath})`,
    async () => {
      for (let allowed = 0; allowed < FILES_AND_FOLDERS.length; allowed++) {
        const f = await fixture(descriptorPath);
        let asked = 0;
        const refused = new Error('no longer authorized');
        await expect(
          f.removeWith({
            permit: () => {
              if (asked++ >= allowed) throw refused;
            },
          }),
        ).rejects.toBe(refused);
        expect([allowed, left(f.tree)]).toEqual([allowed, FILES_AND_FOLDERS.length - allowed]);
      }
    },
  );
  test.skipIf(process.platform !== 'linux')(
    `the permission is asked after each delete's veto, once per unlink and rmdir (descriptor path ${descriptorPath})`,
    async () => {
      const f = await fixture(descriptorPath);
      const order: string[] = [];
      await f.removeWith({
        beforeDelete: async () => void order.push('veto'),
        permit: () => void order.push('permit'),
      });
      expect(order).toEqual(FILES_AND_FOLDERS.flatMap(() => ['veto', 'permit']));
    },
  );
}

/** The walk is a, a/three, a/two, a/ (rmdir), b, b/four, b/ (rmdir), one, the root: each case mounts at one veto. */
test.skipIf(process.platform !== 'linux').each([
  ['the file about to go', 'a/two', '/two', ['a/two', 'b/four', 'one']],
  ['the folder holding the file about to go', 'a/two', '/a', ['a/two', 'b/four', 'one']],
  ['the folder about to go', 'a', '/a', ['a', 'b/four', 'one']],
  ['the folder holding the folder about to go', 'b', '/tree', ['b', 'one']],
])('another device arriving at %s stops the walk with nothing more unlinked', async (_what, at, mount, kept) => {
  let mounted = false;
  const f = await fixture(true, undefined, 0, { arrived: path => mounted && path.endsWith(mount) });
  await expect(
    f.removeWith({
      beforeDelete: async relative => {
        if (relative === at) mounted = true;
      },
    }),
  ).rejects.toThrow();
  expect(kept.filter(name => existsSync(`${f.tree}/${name}`))).toEqual(kept);
});

test.skipIf(process.platform !== 'linux').each([
  ['a file', '/four'],
  ['the removed folder itself', '/tree'],
])('%s already on another device refuses with nothing unlinked', async (_what, mount) => {
  for (const resumed of [false, true]) {
    const f = await fixture(true, mount);
    await expect(f.remove(resumed)).rejects.toThrow();
    expect(f.vetoed).toEqual([]);
    expect(left(f.tree)).toBe(FILES_AND_FOLDERS.length);
  }
});

for (const [name, descriptorPath, variant] of [
  ['exclusive', true, {}],
  ['exclusive, held folder', false, {}],
  ['plain, by path', true, { noExclusiveRename: true }],
  ['plain, held folder', false, { noExclusiveRename: true }],
] as const) {
  test.skipIf(process.platform !== 'linux')(
    `a permission withdrawn before the rename keeps the folder at its name (${name})`,
    async () => {
      const f = await fixture(descriptorPath, undefined, 0, variant);
      const refused = new Error('no longer authorized');
      await expect(
        f.move(() => {
          throw refused;
        }),
      ).rejects.toBe(refused);
      expect([existsSync(f.tree), existsSync(f.moved)]).toEqual([true, false]);
      await f.move(() => undefined);
      expect([existsSync(f.tree), existsSync(f.moved)]).toEqual([false, true]);
    },
  );
}

for (const descriptorPath of [true, false]) {
  test.skipIf(process.platform !== 'linux')(
    `removing an empty folder alone asks the permission last too (descriptor path ${descriptorPath})`,
    async () => {
      const f = await fixture(descriptorPath);
      for (const name of NAMES) await rm(`${f.tree}/${name}`);
      for (const name of ['a', 'b']) await rm(`${f.tree}/${name}`, { recursive: true });
      const refused = new Error('no longer authorized');
      await expect(
        f.removeWith({
          onlyIfEmpty: true,
          permit: () => {
            throw refused;
          },
        }),
      ).rejects.toBe(refused);
      expect(existsSync(f.tree)).toBe(true);
      await f.removeWith({ onlyIfEmpty: true, permit: () => undefined });
      expect(existsSync(f.tree)).toBe(false);
    },
  );
}
