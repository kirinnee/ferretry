import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isLink, isRegularFile, liesIn } from '../../../cli/adapters/regular-file.ts';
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
  const own = async (path: string, cwd = 'app', home = 'home', temp = 'temp') =>
    (await ownFile(join(root, path), join(root, cwd), {
      exists: async at => existsSync(at),
      isRegularFile,
      isLink,
      liesIn,
      home: join(root, home),
      temp: join(root, temp),
    })) !== undefined;
  for (const path of ['app/docs/notes.md', 'temp/draft.md']) expect(await own(path), path).toBe(true);
  // A temp folder behind a link, as on a Mac: the folder may be one, what lies inside may not.
  await symlink(join(root, 'temp'), join(root, 'linked-temp'));
  await symlink(join(root, 'home/key'), join(root, 'temp/innocent.md'));
  expect(await own('linked-temp/draft.md', 'app', 'home', 'linked-temp')).toBe(true);
  expect(await own('linked-temp/innocent.md', 'app', 'home', 'linked-temp')).toBe(false);
  // The checkout itself reached through a link, as a shell writes its folder.
  expect(await own('way-in/docs/notes.md', 'way-in')).toBe(true);
  for (const path of ['home/key', 'app/innocent.md', 'app/linked/key', 'app/docs', 'app/none.md'])
    expect(await own(path), path).toBe(false);
  expect(await isLink(join(root, 'app/none.md'))).toBe(false);
  // A home that is a checkout, or lies in one, known to the shell by a link's name while the ferret stands on the real path.
  await symlink(join(root, 'app/docs'), join(root, 'me'));
  for (const home of ['way-in', 'me']) expect(await own('app/docs/notes.md', 'app', home), home).toBe(false);
  // An ordinary checkout below the home folder, that one under either name, and a home that is not there.
  await symlink(root, join(root, 'home/all'));
  for (const home of ['.', 'home/all', 'nowhere']) expect(await own('app/docs/notes.md', 'app', home), home).toBe(true);
});
