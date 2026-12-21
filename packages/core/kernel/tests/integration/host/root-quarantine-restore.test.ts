import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { FencedPath, RootHandle } from '../../../contract/index.ts';
import { type HostFs, nodeFs } from '../../../host/adapters/node-fs.ts';
import { rootsPortFor } from '../../../host/roots.ts';
const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});
const at = (root: RootHandle, name: string): FencedPath => {
  const result = root.resolve(name);
  if (!result.ok) throw new Error(result.error);
  return result.value;
};
async function fixture(fs: HostFs = nodeFs(() => crypto.randomUUID())) {
  const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-restore-`));
  parents.push(parent);
  const worktrees = `${parent}/worktrees`;
  await mkdir(`${parent}/home/state`, { recursive: true });
  await mkdir(`${worktrees}/original`, { recursive: true });
  await writeFile(`${worktrees}/original/keep`, 'complete');
  const root = rootsPortFor(
    fs,
    { home: `${parent}/home`, plugin: 'ferrets', worktrees },
    ['worktrees'],
    () => undefined,
  ).root('worktrees');
  const original = at(root, 'original');
  const trash = at(root, '.fy-remove-own');
  const identity = (await root.fileIdentity(original))!;
  await root.quarantineRename!(original, trash, identity);
  return { root, original, trash, identity };
}
test('restores the same directory without replacing an original that arrived meanwhile', async () => {
  const f = await fixture();
  await mkdir(f.original);
  await expect(f.root.quarantineRestore!(f.trash, f.original, f.identity)).rejects.toThrow();
  await rm(f.original, { recursive: true });
  await f.root.quarantineRestore!(f.trash, f.original, f.identity);
  expect(await readFile(`${f.original}/keep`, 'utf8')).toBe('complete');
  expect(await f.root.lstat(f.trash)).toBeUndefined();
});

test('native removal names each veto relative to the held tree, including .git and the final folder', async () => {
  const f = await fixture();
  await writeFile(`${f.trash}/.git`, 'metadata pointer');
  await mkdir(`${f.trash}/nested`);
  await writeFile(`${f.trash}/nested/child`, 'bytes');
  const names: (string | undefined)[] = [];
  await f.root.remove(f.trash, {
    expectedIdentity: f.identity,
    beforeDelete: async relative => {
      names.push(relative);
    },
  });
  expect(names.at(-1)).toBe('');
  expect(names.slice().sort()).toEqual(['', '.git', 'keep', 'nested', 'nested/child']);
});
test('restore refuses a wrong identity, a link, an arbitrary source, or a final veto', async () => {
  const f = await fixture();
  await expect(
    f.root.quarantineRestore!(f.trash, f.original, { ...f.identity, inode: f.identity.inode + 1n }),
  ).rejects.toThrow();
  await expect(f.root.quarantineRestore!(at(f.root, 'arbitrary'), f.original, f.identity)).rejects.toThrow();
  await expect(
    f.root.quarantineRestore!(f.trash, f.original, f.identity, async () => {
      throw new Error('veto');
    }),
  ).rejects.toThrow('veto');
  await symlink(f.trash, f.original);
  await expect(f.root.quarantineRestore!(f.trash, f.original, f.identity)).rejects.toThrow();
  expect(await readFile(`${f.trash}/keep`, 'utf8')).toBe('complete');
});
test('restore never falls back to an overwrite-capable rename when exclusive rename is unavailable', async () => {
  const f = await fixture(
    nodeFs(() => crypto.randomUUID(), {
      noReplaceRename: () => {
        throw new Error('unavailable');
      },
    }),
  );
  await expect(f.root.quarantineRestore!(f.trash, f.original, f.identity)).rejects.toMatchObject({
    refusal: 'no_descriptor_reach',
  });
  expect(await readFile(`${f.trash}/keep`, 'utf8')).toBe('complete');
});

test('fleet and agent-homes expose the contract member but refuse quarantine restore authority', async () => {
  const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-restore-refuse-`));
  parents.push(parent);
  await mkdir(`${parent}/home/fleet/homes`, { recursive: true });
  const roots = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    { home: `${parent}/home`, plugin: 'runtimes', worktrees: `${parent}/worktrees` },
    ['fleet', 'agent-homes'],
    () => undefined,
  );
  for (const name of ['fleet', 'agent-homes'] as const) {
    const root = roots.root(name);
    await expect(
      root.quarantineRestore!(at(root, '.fy-remove-own'), at(root, 'original'), { device: 1n, inode: 1n }),
    ).rejects.toMatchObject({ refusal: 'read_only' });
  }
});

test('automatic retention never moves a folder when its atomic inverse is unavailable', async () => {
  const f = await fixture(
    nodeFs(() => crypto.randomUUID(), {
      noReplaceRename: () => {
        throw new Error('unavailable');
      },
    }),
  );
  const next = at(f.root, '.fy-remove-second');
  await expect(f.root.quarantineRename!(f.trash, next, f.identity, undefined, true)).rejects.toMatchObject({
    refusal: 'no_descriptor_reach',
  });
  expect(await readFile(`${f.trash}/keep`, 'utf8')).toBe('complete');
  expect(await f.root.lstat(next)).toBeUndefined();
});
