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

async function fixture(descriptorPath: boolean, foreign?: string) {
  const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-remove-resumed-`));
  cleanup.push(parent);
  const home = `${parent}/home`,
    worktrees = `${parent}/worktrees`;
  await mkdir(home, { mode: 0o700 });
  await mkdir(`${worktrees}/tree/a`, { recursive: true, mode: 0o700 });
  await mkdir(`${worktrees}/tree/b`, { recursive: true, mode: 0o700 });
  for (const name of NAMES) await writeFile(`${worktrees}/tree/${name}`, name);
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
