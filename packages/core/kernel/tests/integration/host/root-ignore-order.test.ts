import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { nodeFs } from '../../../host/adapters/node-fs.ts';
import { rootsPortFor } from '../../../host/roots.ts';
import { loadDescriptorCalls } from '../../../host/adapters/pinned/descriptor-calls.ts';
import { loadProcessBracket } from '../../../host/adapters/pinned/descriptor-bracket.ts';

const cleanup: string[] = [];
afterEach(async () => {
  for (const folder of cleanup.splice(0)) await rm(folder, { recursive: true, force: true });
});

for (const descriptorPath of [true, false]) {
  test.skipIf(process.platform !== 'linux')(
    `.gitignore survives a partial native purge (descriptor path ${descriptorPath})`,
    async () => {
      const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-ignore-order-`));
      cleanup.push(parent);
      const home = `${parent}/home`,
        worktrees = `${parent}/worktrees`,
        tree = `${worktrees}/tree`;
      await mkdir(home, { mode: 0o700 });
      await mkdir(tree, { recursive: true, mode: 0o700 });
      await writeFile(`${tree}/.gitignore`, '*.cache\n');
      await writeFile(`${tree}/a.cache`, 'first');
      await writeFile(`${tree}/b.cache`, 'kept');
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
      const fs = { ...base, list: async (path: string) => [...(await base.list(path))].sort() };
      const root = rootsPortFor(fs, { home, worktrees, plugin: 'ferrets' }, ['worktrees'], () => undefined).root(
        'worktrees',
      );
      const found = root.resolve('tree');
      if (!found.ok) throw new Error('bad fixture path');
      const identity = await root.fileIdentity(found.value);
      if (identity === undefined) throw new Error('missing fixture identity');
      await expect(
        root.remove(found.value, {
          expectedIdentity: identity,
          beforeDelete: async relative => {
            if (relative === 'b.cache') throw new Error('simulated crash');
          },
        }),
      ).rejects.toThrow('simulated crash');
      expect(await readFile(`${tree}/b.cache`, 'utf8')).toBe('kept');
      expect(await readFile(`${tree}/.gitignore`, 'utf8')).toBe('*.cache\n');
      await root.remove(found.value, { expectedIdentity: identity });
      expect(await root.lstat(found.value)).toBeUndefined();
    },
  );
}
