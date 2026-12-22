import { existsSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'bun:test';
import type { ScratchDirectory } from '../../../contract/ports.ts';
import { scratchPort } from '../../../host/scratch.ts';

const open: ScratchDirectory[] = [];
afterEach(async () => {
  for (const folder of open.splice(0)) await folder.close();
});
const folder = async (): Promise<ScratchDirectory> => {
  const made = await scratchPort('fy-scr-').open();
  open.push(made);
  return made;
};

test('identify tells what a name is, from this folder only: a file, a folder, the folder itself', async () => {
  const f = await folder();
  await f.makeDirectory('docker-config');
  await f.writeFile('docker-config/config.json', '{"credHelpers":{}}');
  expect((await f.identify('docker-config/config.json')).kind).toBe('file');
  expect((await f.identify('docker-config')).kind).toBe('directory');
  expect((await f.identify('')).kind).toBe('directory');
});

test('a link is reported as a link and never followed, a name may not escape, a missing name and a closed folder refuse', async () => {
  const f = await folder();
  await f.writeFile('secret.txt', 'x');
  await f.symlink('link', `${f.path}/secret.txt`);
  expect(await f.identify('link')).toMatchObject({ kind: 'link', target: `${f.path}/secret.txt` });
  await expect(f.identify('../etc/passwd')).rejects.toThrow(TypeError);
  await expect(f.identify('absent')).rejects.toThrow();
  await f.close();
  await expect(f.identify('secret.txt')).rejects.toThrow(/closed/u);
  await expect(f.list('')).rejects.toThrow(/closed/u);
});

const within = async <T>(promise: Promise<T>, ms: number): Promise<T | 'hung'> =>
  await Promise.race([promise, Bun.sleep(ms).then(() => 'hung' as const)]);

test('a middle folder swapped for a link is not followed: a read stays inside the folder', async () => {
  const f = await folder();
  await f.makeDirectory('docker-config');
  await f.writeFile('docker-config/config.json', '{"inside":true}');
  const outside = mkdtempSync(join(tmpdir(), 'fy-scr-outside-'));
  writeFileSync(join(outside, 'config.json'), '{"outside":true}');
  try {
    // Another process of this user renames the real folder away and puts a link to a folder it owns in its place.
    renameSync(join(f.path, 'docker-config'), join(f.path, 'docker-config.moved'));
    symlinkSync(outside, join(f.path, 'docker-config'));
    await expect(f.identify('docker-config/config.json')).rejects.toThrow();
    await expect(f.list('docker-config')).rejects.toThrow();
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
});

test('a name replaced by a named pipe is looked at and listed at once, never opened for reading, never waited for', async () => {
  const f = await folder();
  const fifo = join(f.path, 'config.json');
  expect(Bun.spawnSync(['mkfifo', fifo]).exitCode).toBe(0);
  const outcome = await within(
    Promise.all([
      f.identify('config.json'),
      f.list('config.json').then(
        () => 'listed' as const,
        () => 'refused' as const,
      ),
    ]),
    1500,
  );
  // Release a read that is still waiting, so a failing run does not leave a worker held.
  if (outcome === 'hung') Bun.spawnSync(['sh', '-c', `: > '${fifo}'`], { timeout: 2000 });
  expect(outcome).not.toBe('hung');
  expect(outcome).toMatchObject([{ kind: 'other' }, 'refused']);
});

test('close() during a read: close() ends only after every running read has ended, the read finishes on the right folder, and a new read refuses', async () => {
  const f = await folder();
  const deep = Array.from({ length: 12 }, (_, i) => `d${i}`).join('/');
  await f.makeDirectory(deep);
  await f.writeFile(`${deep}/x`, 'x');
  // Several slow reads (twelve steps each) are started and close() is called in the same tick. A number closed while a read
  // still uses it could already belong to another file, so close() must wait for every one of them.
  const order: string[] = [];
  const track = <T>(promise: Promise<T>): Promise<T> => promise.finally(() => order.push('read'));
  const reads = Promise.all([
    track(f.identify(`${deep}/x`)),
    track(f.list(deep)),
    track(f.identify(deep)),
    track(f.identify('')),
    track(f.list('')),
  ]);
  const closing = f.close().then(() => order.push('closed'));
  await expect(f.identify(`${deep}/x`)).rejects.toThrow(/closed/u);
  const [file, names, directory, folderItself, top] = await reads;
  expect(file.kind).toBe('file');
  expect(names).toEqual(['x']);
  expect(directory.kind).toBe('directory');
  expect(folderItself.kind).toBe('directory');
  expect(top).toEqual(['d0']);
  await closing;
  expect(order).toEqual(['read', 'read', 'read', 'read', 'read', 'closed']);
  expect(existsSync(f.path)).toBe(false);
});

test('list: the names a folder holds, from the held descriptor, never through a link; a closed folder, a file and a link refuse', async () => {
  const f = await folder();
  await f.makeDirectory('docker-config');
  await f.writeFile('docker-config/config.json', 'x');
  await f.writeFile('top', 'x');
  expect([...(await f.list(''))].sort()).toEqual(['docker-config', 'top']);
  expect(await f.list('docker-config')).toEqual(['config.json']);
  await expect(f.list('top')).rejects.toThrow();
  await expect(f.list('absent')).rejects.toThrow();
  await expect(f.list('../x')).rejects.toThrow(TypeError);
  const outside = mkdtempSync(join(tmpdir(), 'fy-scr-outside-'));
  try {
    await f.symlink('away', outside);
    await expect(f.list('away')).rejects.toThrow();
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
  await f.close();
  await expect(f.list('')).rejects.toThrow(/closed/u);
});
