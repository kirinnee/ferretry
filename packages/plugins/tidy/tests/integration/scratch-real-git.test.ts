/** The scratch sweep over a real git worktree and a real kernel root: what a person would lose is asserted, not printed. */
import { describe, expect, test } from 'bun:test';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { nodeFs } from '../../../../core/kernel/host/adapters/node-fs.ts';
import { rootsPortFor } from '../../../../core/kernel/host/roots.ts';
import { TidyConfigSchema } from '../../contract/index.ts';
import { rootAsFolders, ScratchCollector } from '../../daemon/lib/scratch-collector.ts';

const HOUR = 3_600_000;
const git = (cwd: string, ...args: string[]) => {
  const r = Bun.spawnSync(['git', '-c', 'user.name=a', '-c', 'user.email=a@b', ...args], { cwd });
  if (r.exitCode !== 0) throw new Error(`${args.join(' ')}: ${r.stderr.toString()}`);
  return r.stdout.toString();
};

async function world() {
  const top = realpathSync(await mkdtemp(`${tmpdir()}/tidy-real-git-`));
  await mkdir(`${top}/home/state/vault`, { recursive: true });
  await writeFile(`${top}/home/state/vault/vault.key`, 'x');
  await mkdir(`${top}/home-worktrees`, { mode: 0o700 });
  await mkdir(`${top}/repo/packages/app`, { recursive: true });
  await writeFile(`${top}/repo/packages/app/index.ts`, 'one\n');
  git(`${top}/repo`, 'init', '-q', '-b', 'main');
  git(`${top}/repo`, 'add', '.');
  git(`${top}/repo`, 'commit', '-qm', 'one');
  const wt = `${top}/home-worktrees/p/repo/feature`;
  git(`${top}/repo`, 'worktree', 'add', '-q', '-b', 'feature', wt);
  await writeFile(`${wt}/packages/app/index.ts`, 'UNCOMMITTED EDIT\n');
  await writeFile(`${wt}/packages/app/new.ts`, 'UNTRACKED\n');
  const root = rootsPortFor(
    nodeFs(() => 'x'),
    { home: `${top}/home`, plugin: 'tidy', worktrees: `${top}/home-worktrees` } as never,
    ['worktrees'],
    () => undefined,
    { random: () => 'r' } as never,
  ).root('worktrees');
  const ferrets = new FakeFerrets();
  const make = (config = { ...TidyConfigSchema.parse({}).scratch, enabled: true }) =>
    new ScratchCollector({
      ferrets,
      worktrees: rootAsFolders(root),
      nowMs: () => Date.now() + 48 * HOUR,
      config: () => config,
      record: async () => undefined,
    });
  const stopped = (id: string, folder: string) =>
    ferrets.add({ id: ferretId(id), state: 'stopped', folder, stateAt: new Date().toISOString() as never });
  return { top, wt, ferrets, make, stopped };
}

describe('the scratch sweep over a real worktree', () => {
  test('a stopped ferret in a subfolder of a worktree keeps its edited and untracked files, forced or not', async () => {
    for (const force of [false, true]) {
      const w = await world();
      w.stopped('helper', `${w.wt}/packages/app`);
      w.ferrets.add({ id: ferretId('lead'), state: 'working', folder: w.wt });
      await w.make().sweep(force);
      expect(await readFile(`${w.wt}/packages/app/index.ts`, 'utf8')).toBe('UNCOMMITTED EDIT\n');
      expect(existsSync(`${w.wt}/packages/app/new.ts`)).toBe(true);
    }
  });

  test('the same holds when no ferret is live at the worktree root', async () => {
    const w = await world();
    w.stopped('helper', `${w.wt}/packages/app`);
    await w.make().sweep(true);
    expect(existsSync(`${w.wt}/packages/app/new.ts`)).toBe(true);
    expect(existsSync(`${w.wt}/packages/app/index.ts`)).toBe(true);
  });

  test('a ferret started through a link under the root that points into a worktree keeps the untracked file', async () => {
    const w = await world();
    await symlink(w.wt, `${w.top}/home-worktrees/ln`);
    w.stopped('helper', `${w.top}/home-worktrees/ln/packages/app`);
    await w.make().sweep(true);
    expect(existsSync(`${w.wt}/packages/app/new.ts`)).toBe(true);
    expect(existsSync(`${w.wt}/packages/app/index.ts`)).toBe(true);
  });

  test('a ferret whose folder is itself a link under the root into a worktree subfolder keeps the files', async () => {
    const w = await world();
    await symlink(`${w.wt}/packages/app`, `${w.top}/home-worktrees/ln-app`);
    w.stopped('helper', `${w.top}/home-worktrees/ln-app`);
    await w.make().sweep(true);
    expect(existsSync(`${w.wt}/packages/app/new.ts`)).toBe(true);
    expect(existsSync(`${w.wt}/packages/app/index.ts`)).toBe(true);
  });

  test('a bare repository inside a plain folder is kept with its notes', async () => {
    const w = await world();
    const d = `${w.top}/home-worktrees/plain`;
    await mkdir(d);
    git(d, 'clone', '-q', '--bare', `${w.top}/repo`, 'x-mirror');
    await writeFile(`${d}/notes.md`, 'only copy');
    w.stopped('b', d);
    await w.make().sweep(true);
    expect(existsSync(`${d}/x-mirror/HEAD`)).toBe(true);
    expect(existsSync(`${d}/notes.md`)).toBe(true);
  });

  test('a plain folder with no repository around it is still cleared when the sweep is on', async () => {
    const w = await world();
    const d = `${w.top}/home-worktrees/plain`;
    await mkdir(d);
    await writeFile(`${d}/scratch.txt`, 'junk');
    w.stopped('c', d);
    const swept = await w.make().sweep(false);
    expect(swept.ferrets).toBe(1);
    expect(existsSync(`${d}/scratch.txt`)).toBe(false);
  });

  test('the switch is off by default: nothing is cleared unless forced', async () => {
    const w = await world();
    w.stopped('helper', `${w.wt}/packages/app`);
    await w.make(TidyConfigSchema.parse({}).scratch).sweep(false);
    expect(existsSync(`${w.wt}/packages/app/new.ts`)).toBe(true);
  });
});
