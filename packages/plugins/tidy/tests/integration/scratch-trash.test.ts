import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, readlink, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { nodeFs, rootsPortFor, state } from '@ferretry/kernel/host';
import { HousekeepingFile } from '../../contract/index.ts';
import { rootAsFolders } from '../../daemon/adapters/scratch-folders.ts';
import { StateScratchTrash } from '../../daemon/adapters/scratch-state.ts';
import { ScratchTrash } from '../../daemon/lib/scratch-trash.ts';

const WEEK = 7 * 24 * 3_600_000;
const cleanup: string[] = [];
afterEach(async () => {
  for (const folder of cleanup.splice(0)) await rm(folder, { recursive: true, force: true });
});
async function world(options: { readonly inUse?: () => Promise<boolean>; readonly onYield?: () => void } = {}) {
  const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-tidy-trash-`));
  cleanup.push(parent);
  const home = `${parent}/home`,
    worktrees = `${parent}/worktrees`;
  await mkdir(`${home}/state/tidy`, { recursive: true, mode: 0o700 });
  await mkdir(`${worktrees}/f1/cache`, { recursive: true, mode: 0o700 });
  await writeFile(`${worktrees}/f1/cache/n`, 'restore me');
  const root = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    { home, worktrees, plugin: 'tidy' },
    ['worktrees'],
    () => undefined,
  ).root('worktrees');
  const journal = new StateScratchTrash(
    state.createStatePort({ home, pluginId: 'tidy', files: [HousekeepingFile], fs: state.createNodeHostFs() }),
  );
  const folders = rootAsFolders(root);
  let now: number | undefined;
  const trash = new ScratchTrash({
    folders,
    state: journal,
    nowMs: () => now ?? Date.now(),
    seed: () => crypto.randomUUID(),
    inUse: async () => (await options.inUse?.()) ?? false,
    withFolderLease: async (_folder, run) => await run(),
    cooperate: async () => {
      options.onYield?.();
      await Bun.sleep(0);
    },
    monotonicMs: () => performance.now(),
  });
  const at = (name: string) => {
    const found = folders.resolve(name);
    if (!found.ok) throw new Error('bad fixture');
    return found.value;
  };
  return {
    home,
    worktrees,
    folders,
    journal,
    trash,
    at,
    expire: () => {
      now = Date.now() + WEEK;
    },
  };
}

test.skipIf(process.platform !== 'linux')(
  'real kernel move, durable journal and purge keep an outward link as an entry',
  async () => {
    const w = await world();
    expect(await w.journal.read()).toMatchObject({ format: 2, trash: [], reclaimedBytes: 0 });
    await writeFile(`${w.worktrees}/precious`, 'keep');
    await symlink(`${w.worktrees}/precious`, `${w.worktrees}/f1/cache/link`);
    await w.trash.move(w.at('f1/cache'), 'f1', 10, async () => {
      expect((await w.journal.read()).trash[0]?.phase).toBe('moving');
    });
    const row = (await w.journal.read()).trash[0]!;
    expect(await readFile(`${w.worktrees}/.fy-trash/${row.batch}/f1/cache/n`, 'utf8')).toBe('restore me');
    expect(await readlink(`${w.worktrees}/.fy-trash/${row.batch}/f1/cache/link`)).toBe(`${w.worktrees}/precious`);
    await w.trash.purge();
    expect((await w.journal.read()).trash).toHaveLength(1);
    w.expire();
    await w.trash.purge();
    expect(await w.folders.lstat(w.at(`.fy-trash/${row.batch}`))).toBeUndefined();
    expect(await w.journal.read()).toMatchObject({ trash: [], reclaimedBytes: 10, reclaimedFerrets: 1 });
    expect(await readFile(`${w.worktrees}/precious`, 'utf8')).toBe('keep');
  },
);

test('a damaged current journal refuses both reading and updating; it never becomes an empty store', async () => {
  const w = await world();
  await writeFile(`${w.home}/state/tidy/housekeeping.json`, '{broken');
  await expect(w.journal.read()).rejects.toThrow('unreadable');
  await expect(w.journal.update(current => current)).rejects.toThrow('could not be recorded');
  expect(await readFile(`${w.home}/state/tidy/housekeeping.json`, 'utf8')).toBe('{broken');
});

test.skipIf(process.platform !== 'linux')(
  'a native purge yields its lease and closes its walk when an owner starts in the gap',
  async () => {
    let busy = false,
      yields = 0;
    const w = await world({
      inUse: async () => busy,
      onYield: () => {
        yields += 1;
        busy = true;
      },
    });
    await Promise.all(
      Array.from({ length: 300 }, async (_, entry) => await writeFile(`${w.worktrees}/f1/cache/file-${entry}`, 'x')),
    );
    await w.trash.move(w.at('f1/cache'), 'f1', 310, async () => {});
    const row = (await w.journal.read()).trash[0]!;
    w.expire();
    await w.trash.purge();
    expect(yields).toBeGreaterThan(0);
    expect((await w.journal.read()).trash[0]?.phase).toBe('purging');
    expect(await w.folders.lstat(w.at(`.fy-trash/${row.batch}`))).toBeDefined();
    busy = false;
    // A later invocation resumes the same identity-pinned remainder after the owner leaves.
    await w.trash.purge();
    expect((await w.journal.read()).trash).toEqual([]);
    expect(await w.journal.read()).toMatchObject({ reclaimedBytes: 310, reclaimedFerrets: 1 });
  },
);
