/** The temporary folder of a dsh ferret over the production roots on a real disk: which folder the patch file opens, and when it opens none. */
import { afterAll, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LaunchSpec } from '@ferretry/core-ferrets/contract';
import type { FerretId, KernelPorts } from '@ferretry/kernel/contract';
import { nodeFs } from '../../../../core/kernel/host/adapters/node-fs.ts';
import { rootsPortFor } from '../../../../core/kernel/host/roots.ts';
import { dshHomes } from '../../daemon/lib/home.ts';

const parents: string[] = [];
afterAll(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

const FERRET = 'f1' as FerretId;

/** A machine whose Ferretry home is written as `named(parent)`, with one launch of `f1` to prepare. */
async function world(named: (parent: string) => Promise<string> = async parent => join(parent, 'fy')) {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'ferretry-dsh-temporary-')));
  parents.push(parent);
  for (const folder of ['fy', 'fy/state', 'fy/state/dsh', 'fy/state/dsh/agent-homes', 'outside']) {
    await mkdir(join(parent, folder), { recursive: true });
    await chmod(join(parent, folder), 0o700);
  }
  const roots = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    { home: await named(parent), plugin: 'dsh', worktrees: join(parent, 'worktrees') },
    ['agent-homes'],
    () => undefined,
  );
  const homes = dshHomes({ roots, clock: { nowMs: () => 0 } } as unknown as KernelPorts, '// the plugin');
  const home = await homes.homeFor(FERRET);
  const spec = { ferret: FERRET, home, parts: [], instructions: [] } as unknown as LaunchSpec;
  const dsh = join(parent, 'fy/state/dsh/agent-homes/f1');
  return { parent, dsh, start: async () => await homes.prepareHome(spec), patch: join(dsh, 'cordis.patch.yml') };
}
const opened = async (patch: string): Promise<unknown> =>
  (
    Bun.YAML.parse(await readFile(patch, 'utf8')) as { id?: string; config?: { additionalWritableRoots?: unknown } }[]
  ).find(layer => layer.id === 'sandbox-policy')?.config?.additionalWritableRoots;

test('the folder is a true one, for its owner alone, at every start', async () => {
  const w = await world();
  await w.start();
  expect(await opened(w.patch)).toEqual([join(w.dsh, 'tmp')]);
  expect((await stat(join(w.dsh, 'tmp'))).mode & 0o777).toBe(0o700);
  await chmod(join(w.dsh, 'tmp'), 0o777);
  await w.start();
  expect((await stat(join(w.dsh, 'tmp'))).mode & 0o777).toBe(0o700);
});

test('a Ferretry home reached through a link: the folder is named by its true path, for dsh takes no other', async () => {
  const w = await world(async parent => {
    await symlink(join(parent, 'fy'), join(parent, 'by-link'));
    return join(parent, 'by-link');
  });
  await w.start();
  expect(await opened(w.patch)).toEqual([join(w.dsh, 'tmp')]);
});

test.each([
  ['out of the home', (w: { parent: string }) => join(w.parent, 'outside')],
  ['to the home itself', () => '.'],
  ['to another folder of the home', () => 'home'],
])(
  'a link in its place, %s: the start is refused, and the patch file of the start before stays',
  async (_what, target) => {
    const w = await world();
    await w.start();
    const before = await readFile(w.patch, 'utf8');
    await rm(join(w.dsh, 'tmp'), { recursive: true });
    await symlink(target(w), join(w.dsh, 'tmp'));
    await expect(w.start()).rejects.toThrow(`${join(w.dsh, 'tmp')}. Remove it and start the ferret again`);
    expect(await readFile(w.patch, 'utf8')).toBe(before);
  },
);
