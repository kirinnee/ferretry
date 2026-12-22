import { expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { ScratchFile } from '../../../../contract/index.ts';
import { StateScratchRegistry } from '../../../../daemon/adapters/scratch/state-registry.ts';
import { WorktreeError } from '../../../../daemon/lib/worktrees/errors.ts';

const row = {
  ferret: 'f1',
  conversation: 'c',
  path: '/tmp/claude-1000/s/123456789012',
  device: '7',
  inode: '9',
  seenAt: '2026-12-01T00:00:00.000Z',
};
const registry = () => {
  const folder = new MemoryStateFolder();
  return { folder, registry: new StateScratchRegistry(folder.port([ScratchFile])) };
};

test('an absent file is an empty registry, and a write is read back', async () => {
  const f = registry();
  expect(await f.registry.read()).toEqual({ seen: [], trash: [] });
  await f.registry.write(doc => ({ ...doc, seen: [row] }));
  expect((await f.registry.read()).seen).toEqual([row]);
});

test('a file that will not parse, or has another shape, is damage and never an empty registry', async () => {
  const f = registry();
  await f.registry.write(doc => ({ ...doc, seen: [row] }));
  const whole = f.folder.raw(ScratchFile) ?? '';
  f.folder.plant(ScratchFile, whole.slice(0, whole.length / 2));
  await expect(f.registry.read()).rejects.toBeInstanceOf(WorktreeError);
  await expect(f.registry.write(doc => doc)).rejects.toThrow('damaged');
  f.folder.plant(ScratchFile, JSON.stringify({ format: 1, seen: [{ ...row, path: 'relative' }], trash: [] }));
  await expect(f.registry.read()).rejects.toThrow('damaged');
});
