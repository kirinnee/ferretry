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
