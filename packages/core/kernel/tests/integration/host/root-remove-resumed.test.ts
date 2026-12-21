import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { nodeFs } from '../../../host/adapters/node-fs.ts';
import { rootsPortFor } from '../../../host/roots.ts';
import { loadDescriptorCalls } from '../../../host/adapters/pinned/descriptor-calls.ts';
import { loadProcessBracket } from '../../../host/adapters/pinned/descriptor-bracket.ts';

const cleanup: string[] = [];
afterEach(async () => {
  for (const folder of cleanup.splice(0)) await rm(folder, { recursive: true, force: true });
});

/** Two identical trees of three folders and four files: one removed whole, one as the continuation of an earlier walk. */
for (const descriptorPath of [true, false]) {
  test.skipIf(process.platform !== 'linux')(
    `a resumed identity-bound removal skips the up-front inspection and still vetoes every delete (descriptor path ${descriptorPath})`,
    async () => {
      const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-remove-resumed-`));
      cleanup.push(parent);
      const home = `${parent}/home`,
        worktrees = `${parent}/worktrees`;
      await mkdir(home, { mode: 0o700 });
      for (const tree of ['first', 'second']) {
        await mkdir(`${worktrees}/${tree}/a`, { recursive: true, mode: 0o700 });
        await mkdir(`${worktrees}/${tree}/b`, { recursive: true, mode: 0o700 });
        for (const name of ['one', 'a/two', 'a/three', 'b/four']) await writeFile(`${worktrees}/${tree}/${name}`, name);
      }
      let listings = 0;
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
      const fs = {
        ...base,
        list: async (path: string) => {
          listings++;
          return await base.list(path);
        },
      };
      const root = rootsPortFor(fs, { home, worktrees, plugin: 'ferrets' }, ['worktrees'], () => undefined).root(
        'worktrees',
      );
      const removal = async (name: string, resumed: boolean) => {
        const found = root.resolve(name);
        if (!found.ok) throw new Error('bad fixture path');
        const identity = await root.fileIdentity(found.value);
        if (identity === undefined) throw new Error('missing fixture identity');
        const vetoed: string[] = [];
        const before = listings;
        await root.remove(found.value, {
          expectedIdentity: identity,
          beforeDelete: async relative => void vetoed.push(relative ?? ''),
          ...(resumed ? { resumed: true as const } : {}),
        });
        expect(await root.lstat(found.value)).toBeUndefined();
        // Every unlink and rmdir is vetoed whichever way the removal started.
        expect(vetoed.sort()).toEqual(['', 'a', 'a/three', 'a/two', 'b', 'b/four', 'one']);
        return listings - before;
      };
      const whole = await removal('first', false);
      const continued = await removal('second', true);
      // The inspection lists every folder of the tree once more (descriptor reads on the held path are not counted here).
      if (descriptorPath) expect(whole - continued).toBe(3);
      else expect(continued).toBeLessThanOrEqual(whole);
    },
  );
}
