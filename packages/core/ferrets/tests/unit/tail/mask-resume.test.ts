import { expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { createMaskSupply } from '../../../tail/lib/remote-masker.ts';
import { line, nextId, settle, tailRig } from './support.ts';

test('restored source cursors are checked before their remote preparation is cleared', async () => {
  const supply = createMaskSupply({
    clock: fixedClock(),
    transport: { ask: async (_ferret, texts) => ({ ok: true, value: { masked: texts, partial: texts } }) },
  });
  await supply.probe();
  const rig = tailRig({ masker: supply });
  const { peer } = await rig.connect();
  rig.files.append('/h/old', line('old'));
  await peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file: '/h/old' });
  await settle();
  await peer.call(nextId(), 'tails.detach', { ferretId: 'oak' });
  const before = rig.files.reads.length;
  await peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file: '/h/new' });
  await settle();
  expect(rig.files.reads.slice(before)[0]?.from).toBe(0);
  await rig.host.stop();
});
