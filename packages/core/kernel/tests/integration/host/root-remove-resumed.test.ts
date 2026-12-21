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

async function fixture(descriptorPath: boolean, foreign?: string, extra = 0) {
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
      return found !== undefined && found.kind === 'directory' && foreign !== undefined && path.endsWith(foreign)
        ? { ...found, device: found.device + 1n }
        : found;
    },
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
  return { remove, vetoed, tree: `${worktrees}/tree` };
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

test.skipIf(process.platform !== 'linux')(
  'the device pre-pass covers the next stretch of the walk, not the whole tree: a folder beyond it is refused when the walk reaches it',
  async () => {
    const whole = await fixture(true, '/z', 1500);
    await expect(whole.remove(false)).rejects.toThrow();
    expect(whole.vetoed).toEqual([]);
    const resumed = await fixture(true, '/z', 1500);
    await expect(resumed.remove(true)).rejects.toThrow();
    // The first thousand names were looked at and the folder was not among them; it is refused on arrival, after earlier names went.
    expect(resumed.vetoed.length).toBeGreaterThan(0);
    expect(existsSync(`${resumed.tree}/z/last`)).toBe(true);
  },
);
