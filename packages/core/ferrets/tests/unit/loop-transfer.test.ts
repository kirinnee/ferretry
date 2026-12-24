import { expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { FerretLoopRunFiles, readTransferredLoopStamp, type FerretRecord } from '../../contract/index.ts';
import { ferretId, T0 } from '../../contract/testing/index.ts';
import { loopTransferBytes } from '../../daemon/lib/ferrets/loop-transfer.ts';
import { loopStampStore } from '../../daemon/lib/ferrets/loop-stamp.ts';

const id = ferretId('invented-copy');
const record: FerretRecord = {
  format: 1,
  id,
  name: 'Copy',
  role: 'helper',
  harness: 'fake',
  runner: 'tmux',
  folder: '/work/example',
  state: 'stopped',
  createdAt: T0,
  stateAt: T0,
};
const run = { task: 'F12', generation: 1, home: 'home-a' };

test('the transfer preserves the active stamp and its original home byte for byte through a new state owner', async () => {
  const source = new MemoryStateFolder().port([FerretLoopRunFiles]);
  await loopStampStore(source, 'home-a').write(id, run);
  const packed = await loopTransferBytes(source, record, () => 'home-a');
  expect(packed).toBeDefined();
  if (packed === undefined) throw new Error('no packed stamp');
  const target = new MemoryStateFolder().port([FerretLoopRunFiles]);
  await target.write(FerretLoopRunFiles, readTransferredLoopStamp(packed), id);
  expect((await loopStampStore(target, 'home-b').read(id)).run).toEqual(run);
});

test('ended travels as ended, while an ordinary ferret contributes no new transfer file', async () => {
  const state = new MemoryStateFolder().port([FerretLoopRunFiles]);
  expect(await loopTransferBytes(state, record, () => 'home-a')).toBeUndefined();
  await loopStampStore(state, 'home-a').write(id, undefined);
  const packed = await loopTransferBytes(state, record, () => 'home-a');
  if (packed === undefined) throw new Error('no ended stamp');
  expect(readTransferredLoopStamp(packed)).toEqual({ state: 'ended', home: 'home-a' });
});

test('a damaged source or unsupported moved format refuses rather than stripping membership', async () => {
  const disk = new MemoryStateFolder();
  disk.plant(FerretLoopRunFiles, '{', id);
  const state = disk.port([FerretLoopRunFiles]);
  await expect(loopTransferBytes(state, record, () => 'home-a')).rejects.toThrow('could not be read');
  for (const value of [
    '{',
    JSON.stringify({ format: 2, ...run, state: 'active' }),
    JSON.stringify({ format: 1, ...run, state: 'active', arbitrary: true }),
  ])
    expect(() => readTransferredLoopStamp(new TextEncoder().encode(value))).toThrow();
});

test('carried and restored stamps choose active over ended, and ended over none', async () => {
  const { stricterLoopStamp } = await import('../../contract/loop-transfer.ts');
  const active = { ...run, state: 'active' as const };
  const ended = { home: 'home-a', state: 'ended' as const };
  expect(stricterLoopStamp(active, ended)).toEqual(active);
  expect(stricterLoopStamp(ended, active)).toEqual(active);
  expect(stricterLoopStamp(undefined, ended)).toEqual(ended);
  expect(stricterLoopStamp(ended, undefined)).toEqual(ended);
  expect(stricterLoopStamp(active, { ...active })).toEqual(active);
  for (const changed of [{ task: 'F13' }, { generation: 2 }, { home: 'home-b' }])
    expect(() => stricterLoopStamp(active, { ...active, ...changed })).toThrow('different runs');
});
