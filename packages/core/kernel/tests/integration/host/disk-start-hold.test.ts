import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { nodeHostFacts, undeclaredHostFacts } from '../../../host/adapters/host-facts.ts';
import { diskFreeFraction } from '../../../host/disk-pressure.ts';
const folders: string[] = [];
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});
test('total and available disk bytes read through the existing HostFacts port', async () => {
  const folder = await mkdtemp(`${tmpdir()}/fy-disk-hold-`);
  folders.push(folder);
  const facts = nodeHostFacts();
  const total = await facts.diskTotalBytes(folder);
  const free = await facts.diskFreeBytes(folder);
  expect(total).toBeGreaterThan(0);
  expect(free).toBeGreaterThanOrEqual(0);
  expect(free!).toBeLessThanOrEqual(total!);
  expect(await diskFreeFraction(facts, folder)).toBeGreaterThanOrEqual(0);
  expect(await facts.diskTotalBytes(`${folder}/missing`)).toBeUndefined();
  await expect(facts.diskTotalBytes('relative')).rejects.toThrow('absolute');
  await symlink('loop', `${folder}/loop`);
  await expect(facts.diskTotalBytes(`${folder}/loop`)).rejects.toThrow();
  const denied = undeclaredHostFacts('fixture', facts);
  expect(() => denied.diskTotalBytes(folder)).toThrow('hostFacts');
});
