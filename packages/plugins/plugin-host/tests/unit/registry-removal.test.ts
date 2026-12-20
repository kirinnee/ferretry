import { expect, test } from 'bun:test';
import { pluginRemoval } from '../../daemon/lib/registry/removal.ts';
import { registryRig } from './registry-support.ts';
import { files } from './support.ts';

test('failed removal restores an approved binary client and refuses to erase changes made during rollback', async () => {
  const rig = registryRig();
  const receipt = await rig.install();
  await rig.host.approve('standup', (await rig.host.view('standup')).pending!.hash);
  const approved = rig.approvals.record.standup!;
  await rig.copies.writeBuilt('standup', approved.hash, 'client', new Uint8Array([1, 2, 3]));
  const remove = await rig.provider.prepareRemove(receipt);
  await remove.apply();
  await remove.rollback();
  expect(await rig.copies.readBuilt('standup', approved.hash, 'client')).toEqual(new Uint8Array([1, 2, 3]));
  const edited = await rig.provider.prepareRemove(receipt);
  await edited.apply();
  rig.source.folders.set('standup', files({ 'mine.txt': 'saved after removal' }));
  await expect(edited.rollback()).rejects.toThrow('changes were kept');
  await rig.host.stop();
});

test('a missing approved copy refuses before removal and a partial failure restores the still-present original', async () => {
  const rig = registryRig();
  await rig.install();
  await rig.host.approve('standup', (await rig.host.view('standup')).pending!.hash);
  const current = rig.source.folders.get('standup');
  const operation = await pluginRemoval('standup', current, {
    ...rig,
    host: {
      ...rig.host,
      remove: async () => {
        throw new Error('remove failed before source');
      },
      boot: async () => {},
      scan: async () => {},
    },
  });
  await expect(operation.apply()).rejects.toThrow('remove failed');
  await operation.rollback();
  expect(rig.source.folders.get('standup')).toBe(current);
  rig.copies.copies.clear();
  await expect(pluginRemoval('standup', current, rig)).rejects.toThrow('approved copy is missing');
  await rig.host.stop();
});
