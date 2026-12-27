import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isOwnFile } from '../../../cli/adapters/own-file.ts';

// The temp folder moves to one of its own in here: else every file of this test would be the ferret's own.
const DEEP = 'app/deep/src/main/java/com/acme/shop/apples/sorted';
let root = '';
const temp = process.env.TMPDIR;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'own-file-'));
  for (const folder of ['app/.git', DEEP, 'home', 'temp']) await mkdir(join(root, folder), { recursive: true });
  for (const file of ['app/notes.md', 'home/key', 'temp/draft.md']) await writeFile(join(root, file), 'x');
  await symlink(join(root, 'home/key'), join(root, 'app/innocent.md'));
  await symlink(join(root, 'app/notes.md'), join(root, 'home/to-notes.md'));
  process.env.TMPDIR = join(root, 'temp');
});
afterEach(async () => {
  if (temp === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = temp;
  await rm(root, { recursive: true, force: true });
});

test('a file of the checkout, from any folder in it, and one of the temp folder are the ferret’s own', async () => {
  for (const cwd of ['app', DEEP]) expect(await isOwnFile(join(root, 'app/notes.md'), join(root, cwd))).toBe(true);
  expect(await isOwnFile(join(root, 'temp/draft.md'), join(root, 'app'))).toBe(true);
  expect(await isOwnFile(join(root, 'home/to-notes.md'), join(root, 'app'))).toBe(true);
});

test('a file elsewhere is not, nor a link in the checkout that leads there, nor a folder or nothing', async () => {
  for (const path of ['home/key', 'app/innocent.md', 'app/deep', 'app/none.md'])
    expect(await isOwnFile(join(root, path), join(root, 'app')), path).toBe(false);
});

test('in no checkout only the temp folder counts: a ferret in the home folder sends no key by a slip', async () => {
  const cwd = join(root, 'home/a/b/c/d/e/f/g/h');
  await mkdir(cwd, { recursive: true });
  await writeFile(join(cwd, 'here.md'), 'x');
  expect(await isOwnFile(join(cwd, 'here.md'), cwd)).toBe(false);
  expect(await isOwnFile(join(root, 'temp/draft.md'), cwd)).toBe(true);
  // Nor in a home folder that is a checkout itself.
  expect(await isOwnFile(join(root, 'app/notes.md'), join(root, 'app/deep'), join(root, 'app'))).toBe(false);
  // Nor in a checkout above the home folder; one whose name only begins like the home's is a checkout as any.
  expect(await isOwnFile(join(root, 'app/notes.md'), join(root, 'app/deep'), join(root, 'app/deep'))).toBe(false);
  expect(await isOwnFile(join(root, 'app/notes.md'), join(root, 'app/deep'), join(root, 'app-two'))).toBe(true);
});
