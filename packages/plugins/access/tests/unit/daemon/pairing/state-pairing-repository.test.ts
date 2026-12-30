import { describe, it } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import should from 'should';
import { StateHeldDevices } from '../../../../daemon/adapters/pairing/state-held-devices.ts';
import { StatePairingRepository } from '../../../../daemon/adapters/pairing/state-pairing-repository.ts';
import type { PairingDeviceRecord } from '../../../../daemon/lib/pairing/index.ts';
import { type DaemonId, DevicesFile, HeldDevicesFile, LIMITED_DEVICE_GRANTS } from '../../../../daemon/lib/wire.ts';

/**
 * What the paired-device document holds on disk, proved over the in-memory Access state (the kernel store's rules,
 * no disk): the document keeps the device's PUBLIC key and nothing that could authenticate as the device.
 */

const DAEMON_ID = `fy_daemon_${'a'.repeat(43)}` as DaemonId;
const DEVICE_ID = 'fy_device_id_aaaaaaaaaaaaaaaaaaaaaa';

/** An Ed25519 SPKI: the fixed DER prefix and 32 key bytes. */
const DEVICE_KEY = Buffer.from([
  0x30,
  0x2a,
  0x30,
  0x05,
  0x06,
  0x03,
  0x2b,
  0x65,
  0x70,
  0x03,
  0x21,
  0x00,
  ...new Array(32).fill(5),
]).toString('base64url');

function fixture() {
  const folder = new MemoryStateFolder();
  return {
    folder,
    repository: new StatePairingRepository(folder.port([DevicesFile])),
    reopen: () => new StatePairingRepository(folder.port([DevicesFile])),
    document: () => folder.raw(DevicesFile),
  };
}

const identity = (daemonName = 'workstation') => ({ daemonId: DAEMON_ID, daemonName });

function record(daemonId: DaemonId): PairingDeviceRecord {
  return {
    id: DEVICE_ID,
    daemonId,
    name: 'Browser device',
    platform: 'browser',
    createdAt: '2026-08-03T12:00:00.000Z',
    lastSeenAt: '2026-08-03T12:00:00.000Z',
    publicKey: DEVICE_KEY,
    grants: LIMITED_DEVICE_GRANTS,
  };
}

describe('StatePairingRepository keeps only the public half', () => {
  it('P4 the device record on disk holds the public key and no private half, token or digest', async () => {
    const { repository, document } = fixture();
    const state = await repository.open(identity());
    await repository.add(record(state.daemonId));

    const written = JSON.parse(document() ?? '{}') as { devices: Record<string, unknown>[] };

    should(Object.keys(written.devices[0] ?? {}).sort()).deepEqual(
      ['createdAt', 'daemonId', 'grants', 'id', 'lastSeenAt', 'name', 'platform', 'publicKey'].sort(),
    );
    should(written.devices[0]?.publicKey).equal(DEVICE_KEY);
  });

  it('P10 should persist the device key as SPKI under the same daemon identity, and nothing that authenticates', async () => {
    const { repository, document, reopen } = fixture();
    const before = await repository.open(identity());
    await repository.add(record(before.daemonId));

    const written = document() ?? '';
    const after = await reopen().open(identity('renamed workstation'));

    should(JSON.parse(written).devices[0].publicKey).equal(DEVICE_KEY);
    should(written).not.match(/token|hash|privateKey/iu);
    should(after.daemonId).equal(before.daemonId);
    should(after.daemonName).equal('renamed workstation');
    should(after.devices).have.length(1);
  });
});

/** Two stores over one folder: this build's, and one that reads `devices.json` alone, as a build before held devices does. */
function heldFixture() {
  const folder = new MemoryStateFolder();
  const files = [DevicesFile, HeldDevicesFile];
  let failing: string | undefined;
  const store = () => {
    const port = folder.port(files);
    const state = {
      ...port,
      read: port.read.bind(port),
      version: port.version.bind(port),
      write: async (...args: Parameters<typeof port.write>) => {
        if (args[0].path === failing) throw new Error('FIXTURE disk full');
        return await port.write(...args);
      },
    } as typeof port;
    return new StatePairingRepository(state, new StateHeldDevices(state));
  };
  const ids = (file: typeof DevicesFile | typeof HeldDevicesFile): readonly string[] =>
    (JSON.parse(folder.raw(file) ?? '{"devices":[]}') as { devices: { id: string }[] }).devices.map(each => each.id);
  return {
    folder,
    store,
    older: () => new StatePairingRepository(folder.port([DevicesFile])),
    free: () => ids(DevicesFile),
    held: () => ids(HeldDevicesFile),
    fail: (path: string | undefined) => {
      failing = path;
    },
  };
}
const OTHER_ID = DEVICE_ID.replace(/.$/u, last => (last === '0' ? '1' : '0'));
const holdTo = (tags: readonly string[]) => (current: PairingDeviceRecord) => ({ ...current, heldTo: tags });
const release = ({ heldTo: _, ...current }: PairingDeviceRecord) => current;

describe('a device held to tags', () => {
  it('stands in a file of its own, comes back held, and a build that reads devices.json alone knows every device but this one', async () => {
    const w = heldFixture();
    const repository = w.store();
    const { daemonId } = await repository.open(identity());
    await repository.add(record(daemonId));
    await repository.add({ ...record(daemonId), id: OTHER_ID });

    await repository.change(DEVICE_ID, holdTo(['garden']));

    should(w.free()).eql([OTHER_ID]);
    should(w.held()).eql([DEVICE_ID]);
    should(w.folder.raw(DevicesFile)).not.containEql('heldTo');
    const again = await w.store().open(identity());
    should(again.devices.map(each => [each.id, each.heldTo])).eql([
      [OTHER_ID, undefined],
      [DEVICE_ID, ['garden']],
    ]);
    should((await w.older().open(identity())).devices.map(each => each.id)).eql([OTHER_ID]);
  });

  it('goes back to the other file when it is let go, and is forgotten whole when it is removed', async () => {
    const w = heldFixture();
    const repository = w.store();
    const { daemonId } = await repository.open(identity());
    await repository.add({ ...record(daemonId), heldTo: ['garden'] });
    should([w.free(), w.held()]).eql([[], [DEVICE_ID]]);

    await repository.change(DEVICE_ID, release);
    should([w.free(), w.held()]).eql([[DEVICE_ID], []]);

    await repository.change(DEVICE_ID, holdTo(['garden']));
    should(await repository.remove(DEVICE_ID)).be.true();
    should([w.free(), w.held()]).eql([[], []]);
  });

  it('is held whichever write of a move is lost, and a removal after it leaves no free copy behind', async () => {
    // Held first: the write of devices.json is lost.
    const narrowing = heldFixture();
    const first = narrowing.store();
    await first.add({ ...record((await first.open(identity())).daemonId) });
    narrowing.fail(DevicesFile.path);
    await first.change(DEVICE_ID, holdTo(['garden']));
    should([narrowing.free(), narrowing.held()]).eql([[DEVICE_ID], [DEVICE_ID]]);
    should((await first.list()).map(each => each.heldTo)).eql([['garden']]);
    narrowing.fail(undefined);
    const restarted = narrowing.store();
    should((await restarted.open(identity())).devices.map(each => each.heldTo)).eql([['garden']]);
    should(await restarted.remove(DEVICE_ID)).be.true();
    should([narrowing.free(), narrowing.held()]).eql([[], []]);

    // Let go: the write of the held file is lost, the change fails, and it stays held.
    const widening = heldFixture();
    const second = widening.store();
    await second.add({ ...record((await second.open(identity())).daemonId), heldTo: ['garden'] });
    widening.fail(HeldDevicesFile.path);
    should(
      await second.change(DEVICE_ID, release).then(
        () => 'let go',
        () => 'refused',
      ),
    ).equal('refused');
    should((await second.list()).map(each => each.heldTo)).eql([['garden']]);
    should((await widening.store().open(identity())).devices.map(each => each.heldTo)).eql([['garden']]);
  });

  it('is shut out when its file is damaged or another machine’s, the others go on, and that file is never written over', async () => {
    for (const text of ['{', '{"format":1,"daemonId":"{ID}","devices":[{"id":"x"}]}', 'foreign']) {
      const w = heldFixture();
      const repository = w.store();
      const { daemonId } = await repository.open(identity());
      await repository.add(record(daemonId));
      await repository.add({ ...record(daemonId), id: OTHER_ID, heldTo: ['garden'] });
      const planted =
        text === 'foreign'
          ? (w.folder.raw(HeldDevicesFile) ?? '').replaceAll(
              daemonId,
              daemonId.replace(/.$/u, end => (end === 'a' ? 'b' : 'a')),
            )
          : text.replace('{ID}', daemonId);
      w.folder.plant(HeldDevicesFile, planted);

      const again = w.store();
      should((await again.open(identity())).devices.map(each => each.id)).eql([DEVICE_ID]);
      await again.touch(DEVICE_ID, '2026-08-04T12:00:00.000Z');
      should((await again.list())[0]?.lastSeenAt).equal('2026-08-04T12:00:00.000Z');
      should(
        await again.change(DEVICE_ID, holdTo(['garden'])).then(
          () => 'held',
          () => 'refused',
        ),
      ).equal('refused');
      should(w.folder.raw(HeldDevicesFile)).equal(planted);
    }
  });
});
