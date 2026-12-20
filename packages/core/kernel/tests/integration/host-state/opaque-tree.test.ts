import { afterEach, expect, test } from 'bun:test';
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { defineState } from '../../../contract/define.ts';
import { createNodeHostFs } from '../../../host/state/host-fs.ts';
import { createStatePort } from '../../../host/state/state-port.ts';

const Tree = defineState({ name: 'pair-open', path: 'pair-open/*', store: 'opaque', format: 1 });
const Other = defineState({ name: 'other', path: 'other/*', store: 'opaque', format: 1 });
const Single = defineState({ name: 'single', path: 'single', store: 'opaque', format: 1 });
const Json = defineState({ name: 'json', path: 'json/*', store: 'json', format: 1 });
const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});
async function fixture() {
  const home = await mkdtemp(`${tmpdir()}/fy-opaque-tree-`);
  homes.push(home);
  const port = createStatePort({ home, pluginId: 'access', files: [Tree, Single, Json], fs: createNodeHostFs() });
  return { home, port, path: (name: string) => port.pathOf(Tree, name) };
}

test('opaque removal refuses linked parents before touching the outside file', async () => {
  const { home, port, path } = await fixture();
  await port.createPrivateDirectory(Tree, 'seed');
  await mkdir(`${home}/outside`);
  await writeFile(`${home}/outside/kept`, 'invented sentinel');
  await symlink(`${home}/outside`, path('alias'));
  await expect(port.remove(Tree, 'alias/kept')).rejects.toThrow();
  expect(await readFile(`${home}/outside/kept`, 'utf8')).toBe('invented sentinel');
});

test('opaque removal preserves a configured home alias and refuses aliases at every level below it', async () => {
  const { home } = await fixture();
  const real = `${home}/actual`;
  const alias = `${home}/chosen`;
  await mkdir(`${real}/state/access/pair-open/one`, { recursive: true });
  await symlink(real, alias);
  const port = createStatePort({ home: alias, pluginId: 'access', files: [Tree], fs: createNodeHostFs() });
  await writeFile(`${real}/state/access/pair-open/one/entry`, 'invented text');
  await port.remove(Tree, 'one/entry');
  expect(await readFile(`${real}/state/access/pair-open/one/entry`, 'utf8').catch(() => undefined)).toBeUndefined();
  await expect(port.stat(Tree, 'one')).rejects.toThrow();
  await expect(port.createPrivateDirectory(Tree, 'new')).rejects.toThrow();

  for (const parent of ['state', 'state/access', 'state/access/pair-open', 'state/access/pair-open/one']) {
    const f = await fixture();
    await f.port.createPrivateDirectory(Tree, 'one');
    const outside = `${f.home}/outside`;
    const suffix = `state/access/pair-open/one/entry`.slice(parent.length + 1);
    const leaf = `${outside}/${suffix}`;
    await mkdir(leaf.slice(0, leaf.lastIndexOf('/')), { recursive: true });
    await writeFile(leaf, 'invented sentinel');
    await rm(`${f.home}/${parent}`, { recursive: true });
    await symlink(outside, `${f.home}/${parent}`);
    await expect(f.port.remove(Tree, 'one/entry')).rejects.toThrow();
    expect(await readFile(leaf, 'utf8')).toBe('invented sentinel');
  }
});

test('opaque removal ignores missing parents and unlinks only a final link or FIFO', async () => {
  const { home, port, path } = await fixture();
  await port.remove(Tree, 'absent/entry');
  await port.createPrivateDirectory(Tree, 'one');
  await writeFile(`${home}/kept`, 'invented sentinel');
  await symlink(`${home}/kept`, path('one/link'));
  await port.remove(Tree, 'one/link');
  expect(await readFile(`${home}/kept`, 'utf8')).toBe('invented sentinel');
  expect(Bun.spawnSync(['mkfifo', path('one/pipe')]).exitCode).toBe(0);
  await port.remove(Tree, 'one/pipe');
  expect(await lstat(path('one/pipe')).catch(() => undefined)).toBeUndefined();
});

test('P106 opaque tree stat uses lstat and removal refuses nonempty directories and links', async () => {
  const { port, path } = await fixture();
  expect(await port.stat(Tree, 'missing')).toBeUndefined();
  await port.createPrivateDirectory(Tree, 'one');
  expect((await lstat(path('one'))).mode & 0o777).toBe(0o700);
  await port.write(Tree, 'redirect' as never, 'one/index.html');
  expect((await lstat(path('one/index.html'))).mode & 0o777).toBe(0o600);
  await utimes(path('one/index.html'), 123, 123);
  expect(await port.stat(Tree, 'one/index.html')).toEqual({ kind: 'file', modifiedMs: 123_000 });
  expect((await port.stat(Tree, 'one'))?.kind).toBe('directory');
  await expect(port.removeEmptyDirectory(Tree, 'one')).rejects.toThrow();
  expect(await readFile(path('one/index.html'), 'utf8')).toBe('redirect');
  await symlink(path('one'), path('alias'));
  expect((await port.stat(Tree, 'alias'))?.kind).toBe('symlink');
  await expect(port.removeEmptyDirectory(Tree, 'alias')).rejects.toThrow();
  await port.remove(Tree, 'one/index.html');
  await port.removeEmptyDirectory(Tree, 'one');
  expect(await port.stat(Tree, 'one')).toBeUndefined();
});

test('P106 createPrivateDirectory is exclusive for existing directories, files and symlinks', async () => {
  const { port, path } = await fixture();
  await port.createPrivateDirectory(Tree, 'fresh');
  await expect(port.createPrivateDirectory(Tree, 'fresh')).rejects.toThrow();
  await mkdir(path('planted'));
  await expect(port.createPrivateDirectory(Tree, 'planted')).rejects.toThrow();
  await writeFile(path('file'), 'kept');
  await expect(port.createPrivateDirectory(Tree, 'file')).rejects.toThrow();
  await symlink(path('planted'), path('link'));
  await expect(port.createPrivateDirectory(Tree, 'link')).rejects.toThrow();
  expect(await readFile(path('file'), 'utf8')).toBe('kept');
});

test('P106 named-tree metadata and directory operations refuse other defs, unsafe names and symlink parents', async () => {
  const { home, port, path } = await fixture();
  for (const def of [Other, Single, Json, { ...Tree, path: 'other/*' }]) {
    await expect(port.stat(def, 'one')).rejects.toThrow();
    await expect(port.removeEmptyDirectory(def, 'one')).rejects.toThrow();
    await expect(port.createPrivateDirectory(def, 'one')).rejects.toThrow();
  }
  for (const name of ['../other', '/absolute', 'x/../other', 'x\0y']) {
    await expect(port.stat(Tree, name)).rejects.toThrow();
    await expect(port.removeEmptyDirectory(Tree, name)).rejects.toThrow();
    await expect(port.createPrivateDirectory(Tree, name)).rejects.toThrow();
  }
  await port.createPrivateDirectory(Tree, 'seed');
  await mkdir(`${home}/outside/empty`, { recursive: true });
  await symlink(`${home}/outside`, path('through'));
  await expect(port.stat(Tree, 'through/empty')).rejects.toThrow();
  await expect(port.removeEmptyDirectory(Tree, 'through/empty')).rejects.toThrow();
  await expect(port.createPrivateDirectory(Tree, 'through/new')).rejects.toThrow();
  expect((await lstat(`${home}/outside/empty`)).isDirectory()).toBe(true);
});

test('entries lists what is directly inside one directory of the tree, never through a link', async () => {
  const { home, port, path } = await fixture();
  expect(await port.entries(Tree, 'missing')).toEqual([]);
  await port.createPrivateDirectory(Tree, 'one');
  await port.write(Tree, 'a' as never, 'one/a.md');
  await port.createPrivateDirectory(Tree, 'one/sub');
  await mkdir(`${home}/outside`, { recursive: true });
  await writeFile(`${home}/outside/secret.txt`, 'x');
  await symlink(`${home}/outside/secret.txt`, path('one/link.txt'));
  const found = [...(await port.entries(Tree, 'one'))].toSorted((left, right) => left.name.localeCompare(right.name));
  expect(found).toEqual([
    { name: 'a.md', kind: 'file' },
    { name: 'link.txt', kind: 'symlink' },
    { name: 'sub', kind: 'directory' },
  ]);
  // A file, a link to a folder, and a folder under a link all list nothing (or are refused), and never reach outside.
  expect(await port.entries(Tree, 'one/a.md')).toEqual([]);
  await symlink(`${home}/outside`, path('alias'));
  expect(await port.entries(Tree, 'alias')).toEqual([]);
  await expect(port.entries(Tree, 'alias/x')).rejects.toThrow();
  await expect(port.entries(Single, 'one')).rejects.toThrow();
  await expect(port.entries(Tree, '../other')).rejects.toThrow();
});
