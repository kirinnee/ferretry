/** Throwaway: copies made by the real update.sh, the older ones deleted (cut off, then again), then update.sh back. */
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { rm as remove, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { HomeCopiesOnDisk } from '../../../packages/core/kernel/host/adapters/home-copies.ts';
import { cleanUp, machine } from './update-machine.ts';

setDefaultTimeout(300_000);
afterEach(cleanUp);
const done = async (copies: HomeCopiesOnDisk) => {
  let view = await copies.read();
  while (view.deleting) {
    await Bun.sleep(20);
    view = await copies.read();
  }
  return view;
};

test('five updates by the script, the older copies deleted in two goes, then back', async () => {
  const it = machine();
  for (let n = 0; n < 5; n += 1) {
    it.write(`data before update ${String(n)}`);
    const ran = it.run();
    process.stdout.write(`BACK update ${String(n)}: ${String(ran.code)} ${ran.last.slice(0, 90)}\n`);
    await Bun.sleep(1100);
  }
  const before = it.beside();
  process.stdout.write(`BACK copies ${JSON.stringify(before)} programs ${JSON.stringify(it.kept())}\n`);
  const cut = new HomeCopiesOnDisk(it.home, async argv => {
    if (argv[0] === 'rm') await remove(join(argv.at(-1) ?? '', 'home.json'), { force: true });
    return argv[0] === 'du' ? { code: 0, out: '' } : { code: 137, out: '' };
  });
  const first = await cut.read();
  const older = first.copies.filter(copy => copy.older).map(copy => copy.stamp);
  process.stdout.write(`BACK way back ${String(first.back)} older ${JSON.stringify(older)}\n`);
  expect(older.length).toBeGreaterThan(0);
  expect((await cut.deleteOlder(older)).kind).toBe('started');
  expect((await done(cut)).failed).toBe(true);
  expect((await readdir(join(it.home, '..'))).some(name => name.endsWith('.deleting'))).toBe(true);
  const again = new HomeCopiesOnDisk(it.home);
  expect((await again.deleteOlder([])).kind).toBe('started');
  const end = await done(again);
  process.stdout.write(`BACK after two goes ${JSON.stringify(it.beside())} way back ${String(end.back)}\n`);
  expect([end.unfinishedKilobytes, end.failed, end.back]).toEqual([0, false, first.back]);
  const ran = it.back();
  process.stdout.write(`BACK back: ${String(ran.code)} ${ran.last.slice(0, 160)} | data now: ${it.data()} | program: ${it.build()}\n`);
  expect([ran.code, ran.last.startsWith('✅ You are back.')]).toEqual([0, true]);
});
