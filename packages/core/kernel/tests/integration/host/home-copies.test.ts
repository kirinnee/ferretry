/** The copies an update leaves, on a real disk: which ones the press may delete, and that nothing else beside the folder is touched. */
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HomeCopiesOnDisk, KEPT_COPIES } from '../../../host/adapters/home-copies.ts';
import { undeclaredUpdateHost, updateHostFor } from '../../../host/adapters/update-host.ts';

const folders: string[] = [];
afterAll(async () => {
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
});

const day = (n: number): string => `202612${String(n).padStart(2, '0')}-120000`;

/** A person's folder with Ferretry in it, and one whole copy for each day. */
async function place(days: readonly number[]) {
  const parent = await mkdtemp(join(tmpdir(), 'fy-copies-'));
  folders.push(parent);
  const home = join(parent, '.ferretry');
  await mkdir(home);
  await writeFile(join(home, 'home.json'), '{"now":true}');
  for (const n of days) {
    const copy = `${home}-before-${day(n)}`;
    await mkdir(join(copy, 'state'), { recursive: true });
    await writeFile(join(copy, 'home.json'), '{}');
    await writeFile(join(copy, 'state', 'data'), 'x'.repeat(8192));
  }
  return { parent, home };
}

const older = async (copies: HomeCopiesOnDisk): Promise<readonly string[]> =>
  (await copies.read()).copies.filter(copy => copy.older).map(copy => copy.stamp);

async function finished(copies: HomeCopiesOnDisk): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    if (!(await copies.read()).deleting) return;
    await Bun.sleep(10);
  }
  throw new Error('the deletion never ended');
}

describe('the copies beside the Ferretry folder', () => {
  test('the newest three stay, the older ones go, and nothing else beside the folder is touched', async () => {
    const { parent, home } = await place([1, 2, 3, 4, 5]);
    await writeFile(`${home}-before-${day(1)}.nix-generation`, '7\n/nix/store/x\n');
    await writeFile(`${home}-before-${day(5)}.nix-generation`, '9\n/nix/store/y\n');
    // Names like a copy's that an update never gave, and a person's own folder.
    for (const other of ['.ferretry-before-mine', '.ferretry-newer-20261201-120000', 'notes'])
      await mkdir(join(parent, other));
    const copies = new HomeCopiesOnDisk(home);
    const view = await copies.read();
    expect(view.copies.map(copy => copy.stamp)).toEqual([day(5), day(4), day(3), day(2), day(1)]);
    expect(view.copies.every(copy => copy.kilobytes >= 8)).toBe(true);
    expect(await older(copies)).toEqual([day(2), day(1)]);
    expect(await copies.deleteOlder([day(1), day(2)])).toEqual({ kind: 'started' });
    await finished(copies);
    expect((await readdir(parent)).sort()).toEqual(
      [
        '.ferretry',
        '.ferretry-before-mine',
        '.ferretry-newer-20261201-120000',
        'notes',
        ...[3, 4, 5].map(n => `.ferretry-before-${day(n)}`),
        `.ferretry-before-${day(5)}.nix-generation`,
      ].sort(),
    );
    expect(await Bun.file(join(home, 'home.json')).text()).toBe('{"now":true}');
  });

  test('the copy to go back to stays, also when it is older than the newest three', async () => {
    const { home } = await place([1, 2, 3, 4, 5, 6]);
    const programs = `${home}-before-${day(2)}.programs`;
    await mkdir(programs);
    await writeFile(join(programs, 'fy'), '');
    const copies = new HomeCopiesOnDisk(home);
    // Half a set of programs is no way back.
    expect(await older(copies)).toEqual([day(3), day(2), day(1)]);
    await writeFile(join(programs, 'fyd'), '');
    expect(await older(copies)).toEqual([day(3), day(1)]);
    await writeFile(`${home}-before-${day(1)}.nix-generation`, '7\n/nix/store/x\n');
    expect(await older(copies)).toEqual([day(3)]);
    expect(KEPT_COPIES).toBe(3);
  });

  test('a link with a copy’s name is not listed and what it points at is not touched', async () => {
    const { parent, home } = await place([3, 4, 5, 6]);
    const mine = join(parent, 'mine');
    await mkdir(mine);
    await writeFile(join(mine, 'keep'), 'x');
    await symlink(mine, `${home}-before-${day(1)}`);
    const copies = new HomeCopiesOnDisk(home);
    expect(await older(copies)).toEqual([day(3)]);
    expect(await copies.deleteOlder([day(3), day(1)])).toEqual({ kind: 'changed' });
    await copies.deleteOlder([day(3)]);
    await finished(copies);
    expect(await Bun.file(join(mine, 'keep')).text()).toBe('x');
  });

  test('a list that is not the list of now deletes nothing', async () => {
    const { parent, home } = await place([1, 2, 3, 4, 5]);
    const copies = new HomeCopiesOnDisk(home);
    const before = (await readdir(parent)).sort();
    for (const shown of [[], [day(1)], [day(1), day(2), day(5)]])
      expect(await copies.deleteOlder(shown)).toEqual({ kind: 'changed' });
    expect((await readdir(parent)).sort()).toEqual(before);
    expect((await copies.read()).deleting).toBe(false);
  });

  test('one that was cut off half way never looks like a copy, is said by its size, and goes with the next press', async () => {
    const { parent, home } = await place([4, 5, 6]);
    await mkdir(`${home}-deleting-${day(1)}`);
    await writeFile(join(`${home}-deleting-${day(1)}`, 'half'), 'x'.repeat(8192));
    const copies = new HomeCopiesOnDisk(home);
    const view = await copies.read();
    expect(view.copies.length).toBe(3);
    expect(view.unfinishedKilobytes).toBeGreaterThanOrEqual(8);
    expect(await copies.deleteOlder([])).toEqual({ kind: 'started' });
    await finished(copies);
    expect((await readdir(parent)).some(name => name.includes('deleting'))).toBe(false);
    // Nothing at all to delete ends at once.
    expect(await copies.deleteOlder([])).toEqual({ kind: 'started' });
    expect((await copies.read()).deleting).toBe(false);
  });

  test('a second press while one runs starts nothing, and a copy that cannot be renamed frees the press again', async () => {
    const { home } = await place([1, 3, 4, 5]);
    const { promise, resolve } = Promise.withResolvers<{ code: number; out: string }>();
    const ran: string[][] = [];
    const copies = new HomeCopiesOnDisk(home, async argv => {
      ran.push([...argv]);
      return argv[0] === 'rm' ? await promise : { code: 0, out: 'x\t\n' };
    });
    expect(await copies.deleteOlder([day(1)])).toEqual({ kind: 'started' });
    expect(await copies.deleteOlder([])).toEqual({ kind: 'busy' });
    expect((await copies.read()).deleting).toBe(true);
    expect(ran[0]).toEqual(['rm', '-rf', '--one-file-system', '--', `${home}-deleting-${day(1)}`]);
    resolve({ code: 0, out: '' });
    await finished(copies);

    const blocked = await place([1, 3, 4, 5]);
    await mkdir(join(`${blocked.home}-deleting-${day(1)}`, 'full'), { recursive: true });
    const stuck = new HomeCopiesOnDisk(blocked.home);
    await expect(stuck.deleteOlder([day(1)])).rejects.toThrow();
    expect((await stuck.read()).deleting).toBe(false);
  });

  test('no copies are an empty list, and the port of the daemon answers the same', async () => {
    const { home } = await place([]);
    const none = { copies: [], unfinishedKilobytes: 0, deleting: false };
    expect(await new HomeCopiesOnDisk(home).read()).toEqual(none);
    const port = updateHostFor({ home, binary: 'fy', release: '5.0.0' })('updates', { report: 'r.json', log: 'u.log' });
    expect(await port.homeCopies()).toEqual(none);
    expect(await port.deleteOlderCopies([])).toEqual({ kind: 'started' });
    const refused = undeclaredUpdateHost('other', '5.0.0');
    await expect(refused.homeCopies()).rejects.toThrow('permissions.updateHost');
    await expect(refused.deleteOlderCopies([])).rejects.toThrow('permissions.updateHost');
  });
});
