import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isLink, isRegularFile } from '../../../cli/adapters/regular-file.ts';
import { ownFile } from '../../../cli/own-file.ts';

let root = '';
beforeEach(async () => {
  // Beside this file, not in a temp folder: there every file is the ferret's own.
  root = await mkdtemp(join(import.meta.dir, 'own-file-'));
  for (const folder of ['app/.git', 'app/docs', 'home', 'temp']) await mkdir(join(root, folder), { recursive: true });
  for (const file of ['app/docs/notes.md', 'home/key', 'temp/draft.md']) await writeFile(join(root, file), 'x');
  await symlink(join(root, 'home/key'), join(root, 'app/innocent.md'));
  await symlink(join(root, 'home'), join(root, 'app/linked'));
  await symlink(join(root, 'app'), join(root, 'way-in'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

test('on a real disk: the checkout’s own file and a draft, but no link in it that leads to a key', async () => {
  const own = async (path: string, cwd = 'app') =>
    (await ownFile(join(root, path), join(root, cwd), {
      exists: async at => existsSync(at),
      isRegularFile,
      isLink,
      home: join(root, 'home'),
      temp: join(root, 'temp'),
    })) !== undefined;
  for (const path of ['app/docs/notes.md', 'temp/draft.md']) expect(await own(path), path).toBe(true);
  // The checkout itself reached through a link, as a shell writes its folder.
  expect(await own('way-in/docs/notes.md', 'way-in')).toBe(true);
  for (const path of ['home/key', 'app/innocent.md', 'app/linked/key', 'app/docs', 'app/none.md'])
    expect(await own(path), path).toBe(false);
  expect(await isLink(join(root, 'app/none.md'))).toBe(false);
});
