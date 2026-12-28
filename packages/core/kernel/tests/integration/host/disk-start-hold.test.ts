import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { nodeHostFacts, undeclaredHostFacts } from '../../../host/adapters/host-facts.ts';
import { readDiskSpace } from '../../../host/disk-pressure.ts';
const folders: string[] = [];
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});
test('one paired disk snapshot and the existing free-byte reader use the HostFacts port', async () => {
  const folder = await mkdtemp(`${tmpdir()}/fy-disk-hold-`);
  folders.push(folder);
  const facts = nodeHostFacts();
  const space = await facts.diskSpace(folder);
  const total = space?.totalBytes,
    free = space?.freeBytes;
  expect(await facts.diskFreeBytes(folder)).toBeGreaterThanOrEqual(0);
  expect(total).toBeGreaterThan(0);
  expect(free).toBeGreaterThanOrEqual(0);
  expect(free!).toBeLessThanOrEqual(total!);
  expect((await readDiskSpace(facts, folder))?.freeBytes).toBeGreaterThanOrEqual(0);
  expect(await facts.diskSpace(`${folder}/missing`)).toBeUndefined();
  await expect(facts.diskSpace('relative')).rejects.toThrow('absolute');
  await symlink('loop', `${folder}/loop`);
  await expect(facts.diskSpace(`${folder}/loop`)).rejects.toThrow();
  const denied = undeclaredHostFacts('fixture', facts);
  expect(() => denied.diskSpace(folder)).toThrow('hostFacts');
});
