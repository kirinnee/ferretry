import { afterEach, expect, test } from 'bun:test';
import { link, mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { nodeFs } from '../../../host/adapters/node-fs.ts';
import type { FencedPath } from '../../../contract/bound.ts';
import type { FerretId } from '../../../contract/ids.ts';
import { privateGuardLookedAtNow } from '../../../host/fence-guard.ts';
import { RootError, rootsPortFor } from '../../../host/roots.ts';

const parents: string[] = [];
const files = ['state/ferrets/sessions/*/environment.json'];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

for (const indexed of [true, false])
  for (const destination of [
    'agent-homes',
    'fleet',
    'downloads',
    'media',
    'attachments',
    'other-session',
    'work',
    'project-files',
  ] as const)
    test(`SEC-PF2 ${indexed ? 'indexed' : 'folder-only'} move into ${destination} stays refused after renewal and restart`, async () => {
      const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-pf2-move-`));
      parents.push(parent);
      const home = `${parent}/home`;
      const source = `${home}/state/ferrets/sessions/S1`;
      const sessionScope = destination === 'media' || destination === 'attachments' ? `f2/${destination}` : 'f2';
      const session = destination === 'media' || destination === 'attachments' || destination === 'other-session';
      const name =
        destination === 'media' || destination === 'attachments' || destination === 'other-session'
          ? 'sessions'
          : destination;
      const base =
        destination === 'work' || destination === 'project-files'
          ? `${parent}/work`
          : session
            ? `${home}/state/ferrets/sessions/${sessionScope}`
            : destination === 'fleet'
              ? `${home}/fleet/F1`
              : `${home}/state/codex/${destination}${destination === 'agent-homes' ? '/F1' : ''}`;
      for (const folder of [base, source]) await mkdir(folder, { recursive: true, mode: 0o700 });
      const credential = `${source}/environment.json`;
      if (indexed) await writeFile(credential, 'FAKE-moved-private', { mode: 0o600 });
      await writeFile(`${base}/own.txt`, 'FAKE-own');
      const make = (fs: ReturnType<typeof nodeFs>) =>
        rootsPortFor(
          fs,
          {
            home,
            plugin: destination === 'fleet' ? 'runtimes' : session ? 'ferrets' : 'codex',
            worktrees: `${home}-worktrees`,
          },
          [name],
          () => ({
            folderOf: () => base as FencedPath,
            check: (_ferret, path) => ({ ok: true, value: path as FencedPath }),
          }),
          {
            privateFiles: files,
            privateRecheckMs: 5000,
            ...(name === 'project-files' ? { projectFiles: ['own.txt', 'moved/**'] } : {}),
          },
        ).root(
          name,
          destination === 'work'
            ? { ferret: 'F1' as FerretId }
            : { subfolder: session ? sessionScope : destination === 'project-files' ? base : 'F1' },
        );
      const fs = nodeFs(() => 'pf2');
      const root = make(fs);
      const read = (handle: typeof root, name: string) => {
        const path = handle.resolve(name);
        if (!path.ok) throw new Error(path.error);
        return handle.readText(path.value);
      };
      expect(await read(root, 'own.txt')).toBe('FAKE-own');
      if (!indexed) await writeFile(credential, 'FAKE-moved-private', { mode: 0o600 });
      const child = Bun.spawn(['mv', source, `${base}/moved`], { stdout: 'ignore', stderr: 'pipe' });
      expect(await child.exited).toBe(0);
      await expect(read(root, 'moved/environment.json')).rejects.toBeInstanceOf(RootError);
      await privateGuardLookedAtNow(fs, home, base, files, 5000);
      await expect(read(root, 'moved/environment.json')).rejects.toBeInstanceOf(RootError);
      // A new adapter loses every in-process index; the on-disk identity ledger must survive it.
      const restarted = make(nodeFs(() => 'restart'));
      await expect(read(restarted, 'moved/environment.json')).rejects.toBeInstanceOf(RootError);
      expect(await read(restarted, 'own.txt')).toBe('FAKE-own');
    });

for (const destination of ['state/other-plugin', 'state', ''] as const)
  test(`SEC-PF2 a move to the fenced home path ${destination || '.'} stays refused by every owner root`, async () => {
    const parent = await realpath(await mkdtemp(`${tmpdir()}/pf2-names-`));
    parents.push(parent);
    const home = `${parent}/home`,
      base = `${home}/${destination}`,
      source = `${home}/state/ferrets/sessions/s1`;
    await mkdir(source, { recursive: true, mode: 0o700 });
    await mkdir(base, { recursive: true, mode: 0o700 });
    await writeFile(`${source}/environment.json`, 'FAKE-private');
    const fs = nodeFs(() => 'pf2');
    await privateGuardLookedAtNow(fs, home, parent, files, 5000);
    await rename(source, `${base}/moved`);
    const ask = async (disk: typeof fs) => {
      for (const name of ['work', 'project-files'] as const) {
        const root = rootsPortFor(
          disk,
          { home, plugin: 'codex', worktrees: `${home}-worktrees` },
          [name],
          () => ({
            folderOf: () => parent as FencedPath,
            check: (_ferret, path) => ({ ok: true, value: path as FencedPath }),
          }),
          { privateFiles: files, privateRecheckMs: 5000, projectFiles: ['**'] },
        ).root(name, name === 'work' ? { ferret: 'f1' as FerretId } : { subfolder: parent });
        expect(root.resolve(`${base}/moved/environment.json`).ok).toBe(false);
      }
    };
    await ask(fs);
    await privateGuardLookedAtNow(fs, home, parent, files, 5000);
    await ask(fs);
    await ask(nodeFs(() => 'restart'));
  });

test('SEC-PF2 an ancestor above a warm parent is checked immediately', async () => {
  const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-pf2-ancestor-`));
  parents.push(parent);
  const home = `${parent}/home`,
    base = `${home}/state/codex/agent-homes/F1`;
  const secret = `${home}/state/ferrets/sessions/S1`;
  for (const folder of [`${base}/a/b`, secret]) await mkdir(folder, { recursive: true, mode: 0o700 });
  await writeFile(`${base}/a/b/file`, 'FAKE-ordinary');
  const root = rootsPortFor(
    nodeFs(() => 'pf2'),
    { home, plugin: 'codex', worktrees: `${home}-worktrees` },
    ['agent-homes'],
    () => undefined,
    { privateFiles: files, privateRecheckMs: 5000 },
  ).root('agent-homes', { subfolder: 'F1' });
  const path = root.resolve('a/b/file');
  if (!path.ok) throw new Error(path.error);
  expect(await root.readText(path.value)).toBe('FAKE-ordinary');
  await rename(`${base}/a/b`, `${secret}/b`);
  await rename(`${base}/a`, `${base}/a.old`);
  await rename(secret, `${base}/a`);
  await expect(root.readText(path.value)).rejects.toBeInstanceOf(RootError);
});

test('SEC-PF2 hard link followed by original unlink does not declassify', async () => {
  const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-pf2-link-`));
  parents.push(parent);
  const home = `${parent}/home`,
    base = `${home}/state/codex/agent-homes/F1`;
  const secret = `${home}/state/ferrets/sessions/S1/environment.json`;
  for (const folder of [base, `${home}/state/ferrets/sessions/S1`])
    await mkdir(folder, { recursive: true, mode: 0o700 });
  await writeFile(secret, 'FAKE-link-private');
  await writeFile(`${base}/own.txt`, 'FAKE-own');
  const fs = nodeFs(() => 'pf2');
  const root = rootsPortFor(
    fs,
    { home, plugin: 'codex', worktrees: `${home}-worktrees` },
    ['agent-homes'],
    () => undefined,
    { privateFiles: files },
  ).root('agent-homes', { subfolder: 'F1' });
  const own = root.resolve('own.txt'),
    alias = root.resolve('alias');
  if (!own.ok || !alias.ok) throw new Error('fixture path');
  await root.readText(own.value);
  await link(secret, alias.value);
  await expect(root.readText(alias.value)).rejects.toBeInstanceOf(RootError);
  await rm(secret);
  await privateGuardLookedAtNow(fs, home, base, files);
  await expect(root.readText(alias.value)).rejects.toBeInstanceOf(RootError);
});
