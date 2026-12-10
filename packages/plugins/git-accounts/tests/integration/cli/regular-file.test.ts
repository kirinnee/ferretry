import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isRegularFile } from '../../../cli/adapters/regular-file.ts';

let root = '';
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'fy-regular-file-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

test('a regular file, and a link that leads to one, are regular; nothing is ever opened', async () => {
  const file = join(root, 'HEAD');
  await writeFile(file, 'ref: refs/heads/main\n');
  await symlink(file, join(root, 'link'));
  expect(await isRegularFile(file)).toBe(true);
  expect(await isRegularFile(join(root, 'link'))).toBe(true);
});

test('a folder, a name that is not there, a dangling link and a link to a folder are not', async () => {
  await mkdir(join(root, 'folder'));
  await symlink(join(root, 'nowhere'), join(root, 'dangling'));
  await symlink(join(root, 'folder'), join(root, 'to-folder'));
  expect(await isRegularFile(join(root, 'folder'))).toBe(false);
  expect(await isRegularFile(join(root, 'absent'))).toBe(false);
  expect(await isRegularFile(join(root, 'dangling'))).toBe(false);
  expect(await isRegularFile(join(root, 'to-folder'))).toBe(false);
});

test('a FIFO answers false at once: a read of it would block until something opened the other end', async () => {
  const fifo = join(root, 'fifo');
  const made = Bun.spawnSync(['mkfifo', fifo]);
  expect(made.exitCode).toBe(0);
  await symlink(fifo, join(root, 'fifo-link'));
  const answers = await Promise.race([
    Promise.all([isRegularFile(fifo), isRegularFile(join(root, 'fifo-link'))]),
    Bun.sleep(5_000).then(() => 'hung' as const),
  ]);
  expect(answers).toEqual([false, false]);
});
