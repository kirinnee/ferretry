import { describe, expect, test } from 'bun:test';
import type { RegistryPartReceipt } from '@ferretry/plugin-registry/contract';
import { contentHash } from '../../daemon/lib/files.ts';
import { registryRig, partOf, packageOf, provenance, target } from './registry-support.ts';
import { files, sha256 } from './support.ts';

test('an orphan adoption refuses a generated extra file at review and a later save at apply', async () => {
  const rig = registryRig();
  await rig.install();
  const retry = await rig.provider.prepare({ part: partOf(), target, previous: undefined });
  rig.edit('plugin.yaml', new TextEncoder().encode('an extra file'));
  await expect(retry.apply({ provenance, bindings: {}, governance: undefined })).rejects.toThrow(
    'changed after review',
  );
  await expect(rig.provider.prepare({ part: partOf(), target, previous: undefined })).rejects.toThrow('another plugin');
  await rig.host.stop();
});

test('a first-install rollback keeps later edits and forgets only its marker when source is already absent', async () => {
  for (const edited of [true, false]) {
    const rig = registryRig();
    const op = await rig.provider.prepare({ part: partOf(), target, previous: undefined });
    await op.apply({ provenance, bindings: {}, governance: undefined });
    if (edited) {
      rig.edit('mine.txt', new Uint8Array([1]));
      await expect(op.rollback()).rejects.toThrow('changes were kept');
      expect(rig.source.folders.get('standup')?.has('mine.txt')).toBe(true);
    } else {
      rig.source.folders.clear();
      await op.rollback();
      expect(await rig.origins.all()).toEqual({});
    }
    await rig.host.stop();
  }
});

test('a receipt cannot remove a same-byte local plugin recreated after Settings removal', async () => {
  const rig = registryRig();
  const receipt = await rig.install();
  expect(await rig.provider.status!(receipt)).toBeUndefined();
  const original = rig.source.folders.get('standup')!;
  await rig.host.remove('standup');
  expect(await rig.provider.status!(receipt)).toBe('removed');
  await expect(rig.provider.prepare({ part: partOf(), target, previous: receipt })).rejects.toThrow('does not own');
  rig.source.folders.set('standup', original);
  await rig.host.scan();
  await rig.host.approve('standup', (await rig.host.view('standup')).pending!.hash);
  const stale = await rig.provider.prepareRemove(receipt);
  await stale.apply();
  await stale.rollback();
  expect(rig.source.folders.get('standup')).toBe(original);
  expect(rig.approvals.record.standup).toBeDefined();
  await rig.host.stop();
});

test('origin is durable before source exposure and disappears on first-install rollback and Settings removal', async () => {
  const rig = registryRig();
  const replace = rig.folders.replace.bind(rig.folders);
  rig.folders.replace = async (...args) => {
    expect((await rig.origins.all()).standup).toEqual({
      id: 'standup',
      publisher: 'Publisher',
      item: provenance.itemId,
      version: 1,
      digest: provenance.digest,
    });
    await replace(...args);
  };
  const operation = await rig.provider.prepare({ part: partOf(), target, previous: undefined });
  rig.failNext();
  await expect(operation.apply({ provenance, bindings: {}, governance: undefined })).rejects.toThrow('after swapping');
  expect((await rig.origins.all()).standup).toBeDefined();
  await operation.rollback();
  expect(await rig.origins.all()).toEqual({});
  await rig.install();
  rig.edit('mine.txt', new Uint8Array([1]));
  expect((await rig.origins.all()).standup).toBeDefined();
  await rig.host.remove('standup');
  expect(await rig.origins.all()).toEqual({});
  await rig.host.stop();
});

test('only the matching interrupted install can adopt a marked folder, and a changed origin invalidates preview', async () => {
  const rig = registryRig();
  await rig.install();
  const retry = await rig.provider.prepare({ part: partOf(), target, previous: undefined });
  await expect(
    retry.apply({
      provenance: { ...provenance, itemId: `itm_${'B'.repeat(22)}` },
      bindings: {},
      governance: undefined,
    }),
  ).rejects.toThrow('different registry item');
  const origin = (await rig.origins.all()).standup!;
  await rig.origins.set({ ...origin, publisher: 'Another publisher' });
  await expect(retry.apply({ provenance, bindings: {}, governance: undefined })).rejects.toThrow('does not own');
  await rig.host.stop();
});

test('adoption rechecks an approval made after preview and never acquires the local plugin', async () => {
  const rig = registryRig();
  await rig.install();
  const retry = await rig.provider.prepare({ part: partOf(), target, previous: undefined });
  await rig.host.approve('standup', (await rig.host.view('standup')).pending!.hash);
  await expect(retry.apply({ provenance, bindings: {}, governance: undefined })).rejects.toThrow('already have');
  await rig.host.stop();
});

test('an approval overlapping adoption waits until its origin write and source check finish', async () => {
  const rig = registryRig();
  await rig.install();
  const hash = (await rig.host.view('standup')).pending!.hash;
  const retry = await rig.provider.prepare({ part: partOf(), target, previous: undefined });
  let release!: () => void;
  const wait = new Promise<void>(resolve => {
    release = resolve;
  });
  let entered!: () => void;
  const writing = new Promise<void>(resolve => {
    entered = resolve;
  });
  const set = rig.origins.set.bind(rig.origins);
  rig.origins.set = async origin => {
    entered();
    await wait;
    await set(origin);
  };
  const applying = retry.apply({ provenance, bindings: {}, governance: undefined });
  await writing;
  let reads = 0;
  const read = rig.source.read.bind(rig.source);
  rig.source.read = async id => {
    reads += 1;
    return await read(id);
  };
  const approving = rig.host.approve('standup', hash);
  await Promise.resolve();
  const overlappingReads = reads;
  release();
  await Promise.all([applying, approving]);
  expect(overlappingReads).toBe(0);
  expect(rig.approvals.record.standup?.hash).toBe(hash);
  await rig.host.stop();
});

test('rollback cannot reclaim an identical local folder after the owner removed its registry origin', async () => {
  const rig = registryRig();
  const operation = await rig.provider.prepare({ part: partOf(), target, previous: undefined });
  await operation.apply({ provenance, bindings: {}, governance: undefined });
  const original = rig.source.folders.get('standup')!;
  await rig.host.remove('standup');
  rig.source.folders.set('standup', original);
  await expect(operation.rollback()).rejects.toThrow('ownership changed');
  expect(rig.source.folders.get('standup')).toBe(original);
  expect(await rig.origins.all()).toEqual({});
  await rig.host.stop();
});

test('uninstall deletes the captured folder and keeps a new save during approval cleanup', async () => {
  const rig = registryRig();
  const receipt = await rig.install();
  const remove = await rig.provider.prepareRemove(receipt);
  const saved = files({ 'mine.txt': 'saved during cleanup' });
  const forget = rig.approvals.delete.bind(rig.approvals);
  rig.approvals.delete = async id => {
    rig.source.folders.set(id, saved);
    await forget(id);
  };
  await remove.apply();
  expect(rig.source.folders.get('standup')).toBe(saved);
  await rig.host.stop();
});

describe('registry plugin provider', () => {
  test('an exact retry adopts source left before a ledger crash without writing or erasing the folder on rollback', async () => {
    const rig = registryRig();
    await rig.install();
    const orphan = rig.source.folders.get('standup');
    const retry = await rig.provider.prepare({ part: partOf(), target, previous: undefined });
    await retry.apply({ provenance, bindings: {}, governance: undefined });
    expect(rig.source.folders.get('standup')).toBe(orphan);
    await retry.rollback();
    expect(rig.source.folders.get('standup')).toBe(orphan);
    expect(rig.approvals.record).toEqual({});
    await rig.host.stop();
  });
  test('installs only source, waits for normal approval, then updates while the approved version keeps running', async () => {
    const rig = registryRig();
    await rig.provider.check!(partOf());
    const operation = await rig.provider.prepare({ part: partOf(), target, previous: undefined });
    expect(operation.view).toMatchObject({
      requiresPasskey: true,
      trustedSourceOnly: true,
      destination: 'plugins:standup',
      fingerprint: 'absent',
      placeholders: [],
    });
    expect(operation.view.review.some(entry => entry.text.includes('Waiting for approval'))).toBe(true);
    const receipt = {
      part: partOf(),
      target,
      state: await operation.apply({ provenance, bindings: {}, governance: undefined }),
    };
    expect(rig.approvals.record).toEqual({});
    expect(rig.launcher.started).toHaveLength(0);
    expect((await rig.host.view('standup')).state).toBe('pending-approval');
    await rig.host.approve('standup', (await rig.host.view('standup')).pending!.hash);
    expect(rig.launcher.started).toHaveLength(1);
    const approved = rig.approvals.record.standup!.hash;
    const updated = await rig.install('1.1.0', receipt);
    expect(rig.approvals.record.standup!.hash).toBe(approved);
    expect((await rig.host.view('standup')).pending?.version).toBe('1.1.0');
    await rig.host.approve('standup', (await rig.host.view('standup')).pending!.hash);
    expect(rig.launcher.started).toHaveLength(2);
    const remove = await rig.provider.prepareRemove(updated);
    await remove.apply();
    expect(rig.source.folders.has('standup')).toBe(false);
    expect(rig.approvals.record.standup).toBeUndefined();
    expect(rig.launcher.started.at(-1)?.channel.sent.some(message => message.t === 'stop')).toBe(true);
    await rig.host.stop();
  });
  test('never overwrites another folder, a different plugin id, a different target or a forged receipt', async () => {
    const rig = registryRig();
    await expect(rig.provider.check!({ ...partOf(), kind: 'tool' })).rejects.toThrow('not a code plugin');
    await expect(
      rig.provider.prepare({
        part: partOf(),
        target: { scope: 'runtime', runtime: 'r', profile: 'p' },
        previous: undefined,
      }),
    ).rejects.toThrow('whole machine');
    rig.source.folders.set('standup', files({ 'readme.txt': 'mine' }));
    await expect(rig.provider.prepare({ part: partOf(), target, previous: undefined })).rejects.toThrow(
      'another plugin',
    );
    rig.source.folders.clear();
    const receipt = await rig.install();
    await expect(
      rig.provider.prepare({ part: partOf(packageOf('1.0.0', 'different')), target, previous: receipt }),
    ).rejects.toThrow('does not own');
    for (const bad of [
      { ...receipt, state: { ...(receipt.state as object), owner: 'forged' } },
      { ...receipt, target: { scope: 'runtime', runtime: 'r', profile: 'p' } },
      { ...receipt, part: { ...receipt.part, kind: 'tool' } },
    ]) {
      await expect(rig.provider.prepareRemove(bad as RegistryPartReceipt)).rejects.toThrow();
    }
    await rig.host.stop();
  });
  test('holds the destination fingerprint, refuses local edits, and honors only the held replace-edits choice', async () => {
    const rig = registryRig();
    const receipt = await rig.install();
    rig.edit('readme.txt', new TextEncoder().encode('my edit'));
    await expect(rig.provider.prepare({ part: partOf(packageOf('1.1.0')), target, previous: receipt })).rejects.toThrow(
      'Replace my edits',
    );
    await expect(rig.provider.prepareRemove(receipt)).rejects.toThrow('edited locally');
    const replace = await rig.provider.prepare({
      part: partOf(packageOf('1.1.0')),
      target,
      previous: receipt,
      replaceEdited: true,
    });
    const old = await contentHash(rig.source.folders.get('standup')!, sha256);
    await replace.apply({ provenance, bindings: {}, governance: undefined });
    await replace.rollback();
    expect(await contentHash(rig.source.folders.get('standup')!, sha256)).toBe(old);
    await replace.rollback();
    const stale = await rig.provider.prepare({
      part: partOf(packageOf('1.2.0')),
      target,
      previous: receipt,
      replaceEdited: true,
    });
    rig.edit('new.txt', new TextEncoder().encode('later edit'));
    await expect(stale.apply({ provenance, bindings: {}, governance: undefined })).rejects.toThrow('changed');
    await expect(stale.rollback()).rejects.toThrow('changes were kept');
    await rig.host.stop();
  });
  test('rolls back partial writes and an unapproved first install without granting approval', async () => {
    const rig = registryRig();
    const op = await rig.provider.prepare({ part: partOf(), target, previous: undefined });
    await op.rollback();
    rig.failNext();
    await expect(op.apply({ provenance, bindings: {}, governance: undefined })).rejects.toThrow('after swapping');
    await op.rollback();
    expect(rig.source.folders.size).toBe(0);
    expect(rig.approvals.record).toEqual({});
    const fresh = await rig.provider.prepare({ part: partOf(), target, previous: undefined });
    await fresh.apply({ provenance, bindings: {}, governance: undefined });
    await fresh.rollback();
    expect(rig.source.folders.size).toBe(0);
    await rig.host.stop();
  });
  test('refuses unsigned provenance even if a caller reaches apply directly', async () => {
    const rig = registryRig();
    const op = await rig.provider.prepare({ part: partOf(), target, previous: undefined });
    await expect(
      op.apply({ provenance: { ...provenance, source: 'public' } as never, bindings: {}, governance: undefined }),
    ).rejects.toThrow('signed registry');
    await op.rollback();
    expect(rig.source.folders.size).toBe(0);
  });
  test('restores the approved source, both built halves, rejection history and running state after a failed uninstall', async () => {
    const rig = registryRig();
    const receipt = await rig.install();
    await rig.host.approve('standup', (await rig.host.view('standup')).pending!.hash);
    const record = structuredClone(rig.approvals.record.standup!);
    await rig.approvals.reject('standup', 'f'.repeat(64));
    const remove = await rig.provider.prepareRemove(receipt);
    await remove.rollback();
    await remove.apply();
    await remove.rollback();
    await remove.rollback();
    expect(rig.approvals.record.standup).toEqual(record);
    expect((await rig.approvals.rejected()).standup).toEqual(['f'.repeat(64)]);
    expect(rig.source.folders.has('standup')).toBe(true);
    expect((await rig.host.view('standup')).state).toBe('running');
    const staleRemove = await rig.provider.prepareRemove(receipt);
    rig.edit('later.txt', new Uint8Array([1]));
    await expect(staleRemove.apply()).rejects.toThrow('changed before removal');
    await rig.host.stop();
  });
  test('uses the live committed approval reader for the source mark, never a prepared install', async () => {
    const rig = registryRig();
    expect(await rig.installed('standup')).toBeUndefined();
    rig.provider.approvedReader!(async () => [
      { installId: `ins_${'A'.repeat(22)}`, part: partOf(), target, provenance },
    ]);
    expect((await rig.installed('standup'))?.part).toEqual(partOf());
    expect(await rig.installed('other')).toBeUndefined();
    rig.provider.approvedReader!(async () => []);
    expect(await rig.installed('standup')).toBeUndefined();
  });
});

test('an exact source retry never takes over a plugin the owner already approved, even if its folder is missing', async () => {
  const rig = registryRig();
  await rig.install();
  await rig.host.approve('standup', (await rig.host.view('standup')).pending!.hash);
  await expect(rig.provider.prepare({ part: partOf(), target, previous: undefined })).rejects.toThrow(
    'You already have a plugin called standup',
  );
  rig.source.folders.clear();
  await expect(rig.provider.prepare({ part: partOf(), target, previous: undefined })).rejects.toThrow(
    'Remove it first',
  );
  await rig.host.stop();
});

test('a scan during the directory-swap gap keeps the approved process, approval and visible row', async () => {
  const rig = registryRig();
  await rig.install();
  await rig.host.approve('standup', (await rig.host.view('standup')).pending!.hash);
  const approved = structuredClone(rig.approvals.record.standup);
  const source = rig.source.folders.get('standup')!;
  rig.source.folders.delete('standup');
  await rig.host.scan();
  expect((await rig.host.view('standup')).state).toBe('running');
  expect(rig.approvals.record.standup).toEqual(approved);
  expect(rig.launcher.started[0]?.channel.sent.some(message => message.t === 'stop')).toBe(false);
  rig.source.folders.set('standup', source);
  await rig.host.stop();
});

test('an approved plugin update requires whatChanged and keeps the same route prefix', async () => {
  const rig = registryRig();
  const previous = await rig.install();
  await rig.host.approve('standup', (await rig.host.view('standup')).pending!.hash);
  const pkg = packageOf('1.1.0');
  const manifest = pkg.files.find(file => file.path === 'manifest.ts')!;
  manifest.content = manifest.content.replace(/\s*"whatChanged": "First version.",/u, '');
  manifest.size = new TextEncoder().encode(manifest.content).length;
  await expect(rig.provider.prepare({ part: partOf(pkg), target, previous })).rejects.toThrow('whatChanged');
  await expect(rig.provider.prepare({ part: partOf(packageOf('1.1.0')), target, previous })).resolves.toMatchObject({
    view: { destination: 'plugins:standup' },
  });
  await rig.host.stop();
});

test('a hold parks the plugin a receipt installed, and releasing it starts it again', async () => {
  const rig = registryRig();
  const receipt = await rig.install();
  await rig.provider.hold!(receipt, 'Withdrawn by its publisher');
  expect(rig.holds).toEqual({ standup: 'Withdrawn by its publisher' });
  expect((await rig.host.view('standup')).state).toBe('parked');
  await rig.provider.hold!(receipt, undefined);
  expect(rig.holds).toEqual({});
  await rig.host.stop();
});

test('a hold refuses a receipt that does not own the plugin', async () => {
  const rig = registryRig();
  const receipt = await rig.install();
  await expect(
    rig.provider.hold!({ ...receipt, state: { ...(receipt.state as object), owner: 'someone else' } }, 'Blocked'),
  ).rejects.toThrow('does not own');
  await rig.host.stop();
});
