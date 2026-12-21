import { expect, test } from 'bun:test';
import { pluginRemoval } from '../../daemon/lib/registry/removal.ts';
import { reconcilePluginOrigins } from '../../daemon/lib/registry/origins.ts';
import { registryRig } from './registry-support.ts';
import { files } from './support.ts';

test('startup origin cleanup waits for an install holding the plugin mutation turn', async () => {
  const rig = registryRig();
  await rig.install();
  const source = rig.source.folders.get('standup')!;
  rig.source.folders.clear();
  let release!: () => void;
  const wait = new Promise<void>(resolve => {
    release = resolve;
  });
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {
    entered = resolve;
  });
  const installing = rig.host.mutate('standup', async () => {
    entered();
    await wait;
    rig.source.folders.set('standup', source);
  });
  await ready;
  const cleanup = reconcilePluginOrigins({ ...rig, folders: rig.source });
  await Promise.resolve();
  release();
  await Promise.all([installing, cleanup]);
  expect((await rig.origins.all()).standup).toBeDefined();
  rig.source.folders.clear();
  await reconcilePluginOrigins({ ...rig, folders: rig.source });
  expect(await rig.origins.all()).toEqual({});
  await reconcilePluginOrigins({ ...rig, folders: rig.source });
  await rig.host.stop();
});

test('startup retains the origin of an approved plugin whose editable folder is gone', async () => {
  const rig = registryRig();
  await rig.install();
  await rig.host.approve('standup', (await rig.host.view('standup')).pending!.hash);
  rig.source.folders.clear();
  await reconcilePluginOrigins({ ...rig, folders: rig.source });
  expect((await rig.origins.all()).standup).toBeDefined();
  await rig.host.stop();
});

test('rollback preserves an origin established by a later registry transaction', async () => {
  const rig = registryRig();
  const receipt = await rig.install();
  const old = (await rig.origins.all()).standup!;
  const operation = await rig.provider.prepareRemove(receipt);
  await operation.apply();
  const newer = { ...old, version: old.version + 1 };
  await rig.origins.set(newer);
  await expect(operation.rollback()).rejects.toThrow('ownership changed');
  expect((await rig.origins.all()).standup).toEqual(newer);
  await rig.host.stop();
});

test('forgetting a folderless origin holds the mutation turn until its marker is deleted', async () => {
  const rig = registryRig();
  const receipt = await rig.install();
  rig.source.folders.clear();
  const operation = await rig.provider.prepareRemove(receipt);
  const origin = (await rig.origins.all()).standup!;
  let release!: () => void;
  const wait = new Promise<void>(resolve => {
    release = resolve;
  });
  let entered!: () => void;
  const deleting = new Promise<void>(resolve => {
    entered = resolve;
  });
  const remove = rig.origins.delete;
  rig.origins.delete = async id => {
    entered();
    await wait;
    await remove(id);
  };
  const removal = operation.apply();
  await deleting;
  let nextStarted = false;
  const next = rig.host.mutate('standup', async () => {
    nextStarted = true;
    await rig.origins.set({ ...origin, version: origin.version + 1 });
  });
  await Promise.resolve();
  const overlapped = nextStarted;
  release();
  await Promise.all([removal, next]);
  expect(overlapped).toBe(false);
  expect((await rig.origins.all()).standup?.version).toBe(origin.version + 1);
  await rig.host.stop();
});

test('an install retry ahead of a folderless uninstall keeps its source and origin', async () => {
  const rig = registryRig();
  const receipt = await rig.install();
  const original = rig.source.folders.get('standup')!;
  rig.source.folders.clear();
  const operation = await rig.provider.prepareRemove(receipt);
  const mutate = rig.host.mutate.bind(rig.host);
  rig.host.mutate = async (id, action) =>
    mutate(id, async () => {
      rig.source.folders.set(id, original);
      return await action();
    });
  await expect(operation.apply()).rejects.toThrow('changed before removal');
  expect((await rig.origins.all()).standup).toBeDefined();
  expect(rig.source.folders.get('standup')).toEqual(original);
  await rig.host.stop();
});

test('failed rollback cannot give registry ownership to an identical local replacement', async () => {
  const rig = registryRig();
  const receipt = await rig.install();
  const original = rig.source.folders.get('standup')!;
  const operation = await rig.provider.prepareRemove(receipt);
  await operation.apply();
  const set = rig.origins.set;
  rig.origins.set = async origin => {
    await set(origin);
    rig.source.folders.set('standup', new Map(original));
  };
  await expect(operation.rollback()).rejects.toThrow('changed after review');
  expect(await rig.origins.all()).toEqual({});
  await (await rig.provider.prepareRemove(receipt)).apply();
  expect(rig.source.folders.get('standup')).toEqual(original);
  await rig.host.stop();
});

test('forgetting an interrupted install with no folder clears only its origin and can restore that marker', async () => {
  const rig = registryRig();
  const receipt = await rig.install();
  rig.source.folders.clear();
  const operation = await rig.provider.prepareRemove(receipt);
  await operation.apply();
  expect(await rig.origins.all()).toEqual({});
  await operation.rollback();
  expect((await rig.origins.all()).standup).toBeDefined();
  expect(rig.source.folders.size).toBe(0);
  await rig.host.stop();
});

test('removal rollback restores foreign origin before its source folder becomes visible', async () => {
  const rig = registryRig();
  const receipt = await rig.install();
  const operation = await rig.provider.prepareRemove(receipt);
  await operation.apply();
  const replace = rig.folders.replace.bind(rig.folders);
  rig.folders.replace = async (...args) => {
    if (args[2] !== undefined) expect((await rig.origins.all()).standup).toBeDefined();
    await replace(...args);
  };
  await operation.rollback();
  await rig.host.stop();
});

test('a restore that lands before cleanup fails keeps its foreign provenance', async () => {
  const rig = registryRig();
  const receipt = await rig.install();
  const original = rig.source.folders.get('standup')!;
  const operation = await rig.provider.prepareRemove(receipt);
  await operation.apply();
  rig.failNext();
  await expect(operation.rollback()).rejects.toThrow('after swapping');
  expect(rig.source.folders.get('standup')).toEqual(original);
  expect((await rig.origins.all()).standup).toBeDefined();
  await rig.host.stop();
});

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
      mutate: rig.host.mutate.bind(rig.host),
      remove: async () => {
        throw new Error('remove failed before source');
      },
      boot: async () => {},
      scan: async () => {},
      discardHold: async () => {},
    },
  });
  await expect(operation.apply()).rejects.toThrow('remove failed');
  await operation.rollback();
  expect(rig.source.folders.get('standup')).toBe(current);
  rig.copies.copies.clear();
  await expect(pluginRemoval('standup', current, rig)).rejects.toThrow('approved copy is missing');
  await rig.host.stop();
});

test('a failed uninstall never restarts a held plugin: the hold lasts through the rollback', async () => {
  const rig = registryRig();
  const receipt = await rig.install();
  await rig.host.approve('standup', (await rig.host.view('standup')).pending!.hash);
  await rig.provider.hold!(receipt, 'Withdrawn by its publisher');
  const started = rig.launcher.started.length;
  const remove = await rig.provider.prepareRemove(receipt);
  await remove.apply();
  expect(rig.holds).toEqual({ standup: 'Withdrawn by its publisher' });
  await remove.rollback();
  expect(rig.holds).toEqual({ standup: 'Withdrawn by its publisher' });
  expect(rig.launcher.started).toHaveLength(started);
  const view = await rig.host.view('standup');
  expect(view.state).toBe('parked');
  expect(view.reason).toBe('Withdrawn by its publisher');
  await rig.host.stop();
});

test('the hold is discarded only after the removal commits', async () => {
  const rig = registryRig();
  const receipt = await rig.install();
  await rig.host.approve('standup', (await rig.host.view('standup')).pending!.hash);
  await rig.provider.hold!(receipt, 'Blocked');
  const remove = await rig.provider.prepareRemove(receipt);
  await remove.apply();
  expect(rig.holds).toEqual({ standup: 'Blocked' });
  await remove.committed!();
  expect(rig.holds).toEqual({});
  await rig.host.stop();
});
