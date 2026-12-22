import { mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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

test('reads back exactly the bytes written, from this folder only', async () => {
  const f = await folder();
  await f.makeDirectory('docker-config');
  await f.writeFile('docker-config/config.json', '{"credHelpers":{}}');
  expect(new TextDecoder().decode(await f.readFile('docker-config/config.json'))).toBe('{"credHelpers":{}}');
});

test('a link is never followed, a name may not escape, a directory or an oversize file is not read, a closed folder refuses', async () => {
  const f = await folder();
  await f.writeFile('secret.txt', 'x');
  await f.symlink('link', `${f.path}/secret.txt`);
  await expect(f.readFile('link')).rejects.toThrow();
  await expect(f.readFile('../etc/passwd')).rejects.toThrow(TypeError);
  await expect(f.readFile('absent')).rejects.toThrow();
  await f.makeDirectory('dir');
  await expect(f.readFile('dir')).rejects.toThrow(/regular file/u);
  await f.writeFile('big', new Uint8Array(1_048_577));
  await expect(f.readFile('big')).rejects.toThrow(/regular file/u);
  await f.close();
  await expect(f.readFile('secret.txt')).rejects.toThrow(/closed/u);
});

const within = async <T>(promise: Promise<T>, ms: number): Promise<T | 'hung'> =>
  await Promise.race([promise, Bun.sleep(ms).then(() => 'hung' as const)]);

test('a middle folder swapped for a link is not followed: the read stays inside the folder', async () => {
  const f = await folder();
  await f.makeDirectory('docker-config');
  await f.writeFile('docker-config/config.json', '{"inside":true}');
  const outside = mkdtempSync(join(tmpdir(), 'fy-scr-outside-'));
  writeFileSync(join(outside, 'config.json'), '{"outside":true}');
  try {
    // Another process of this user renames the real folder away and puts a link to a folder it owns in its place.
    renameSync(join(f.path, 'docker-config'), join(f.path, 'docker-config.moved'));
    symlinkSync(outside, join(f.path, 'docker-config'));
    await expect(f.readFile('docker-config/config.json')).rejects.toThrow();
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
});

test('a file replaced by a named pipe is refused at once, never waited for', async () => {
  const f = await folder();
  const fifo = join(f.path, 'config.json');
  expect(Bun.spawnSync(['mkfifo', fifo]).exitCode).toBe(0);
  const outcome = await within(
    f.readFile('config.json').then(
      () => 'read' as const,
      () => 'refused' as const,
    ),
    1500,
  );
  // Release a read that is still waiting, so a failing run does not leave a worker held.
  if (outcome === 'hung') Bun.spawnSync(['sh', '-c', `: > '${fifo}'`], { timeout: 2000 });
  expect(outcome).toBe('refused');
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
