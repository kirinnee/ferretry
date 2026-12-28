import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeDesignDisk } from '../../../cli/adapters/design-disk.ts';

const made: string[] = [];
afterEach(async () => {
  for (const path of made.splice(0)) await rm(path, { recursive: true, force: true });
});
const folder = async (): Promise<string> => {
  const path = await mkdtemp(join(tmpdir(), 'fy-design-disk-'));
  made.push(path);
  return path;
};
const disk = new NodeDesignDisk();

test('a folder: its files with their size, hidden ones left out', async () => {
  const root = await folder();
  await mkdir(join(root, 'pictures'));
  await writeFile(join(root, 'a.md'), '# A\n');
  await writeFile(join(root, '.hidden.md'), '# H\n');
  await writeFile(join(root, 'pictures', 'bed.png'), 'bed');
  const read = await disk.folder(root);
  if ('refused' in read) throw new Error(read.refused);
  expect(read.files.toSorted((one, other) => one.path.localeCompare(other.path))).toEqual([
    { path: 'a.md', bytes: 4 },
    { path: 'pictures/bed.png', bytes: 3 },
  ]);
  expect(new TextDecoder().decode(await read.read('a.md'))).toBe('# A\n');
});

test('a link, a missing folder, a file in its place and a folder too deep are refused', async () => {
  const root = await folder();
  await writeFile(join(root, 'a.md'), '# A\n');
  expect(await disk.folder(join(root, 'gone'))).toMatchObject({
    refused: expect.stringContaining('there is no folder'),
  });
  expect(await disk.folder(join(root, 'a.md'))).toMatchObject({ refused: expect.stringContaining('is no folder') });
  await mkdir(join(root, '1/2/3/4/5'), { recursive: true });
  expect(await disk.folder(root)).toMatchObject({ refused: expect.stringContaining('too deep') });
  const other = await folder();
  await symlink(join(root, 'a.md'), join(other, 'b.md'));
  expect(await disk.folder(other)).toMatchObject({ refused: expect.stringContaining('b.md is a link') });
});

test('it writes into a new folder only, and never over a file', async () => {
  const root = await folder();
  const fresh = join(root, 'new', 'garden');
  expect(await disk.emptyFolder(fresh)).toBeUndefined();
  await disk.write(fresh, 'pictures/bed.png', new TextEncoder().encode('bed'));
  expect(await readFile(join(fresh, 'pictures', 'bed.png'), 'utf8')).toBe('bed');
  await expect(disk.write(fresh, 'pictures/bed.png', new Uint8Array([1]))).rejects.toThrow('EEXIST');
  expect(await disk.emptyFolder(fresh)).toContain('is not empty');
  expect(await disk.emptyFolder(join(fresh, 'pictures', 'bed.png'))).toContain('is no folder');
});

test('an empty folder is good to write into; a path through a file, and far too many files, are said', async () => {
  const root = await folder();
  expect(await disk.emptyFolder(root)).toBeUndefined();
  await Promise.all(
    Array.from({ length: 2_001 }, async (_, at) => await writeFile(join(root, `${String(at)}.md`), '')),
  );
  expect(await disk.folder(root)).toMatchObject({ refused: expect.stringContaining('more than 2000 files') });
  const said = await disk.folder(join(root, '0.md', 'x')).then(() => 'read', String);
  expect(said).toContain('ENOTDIR');
});
