/**
 * A device's permissions and unlock are changed one at a time, from what is true then.
 *
 * Two changes that start together are worked out one after the other, the second from what the first wrote, in the file and
 * in the live registry alike. The order is FORCED here by a gate on the document's write (no timing, no clock): the first
 * write is held while the second change is started, then both are let go. Real state store, real repository, real
 * pairing service and the two real change services.
 */
import { describe, it } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import type { StatePort } from '@ferretry/kernel/contract';
import should from 'should';
import { StatePairingRepository } from '../../../../daemon/adapters/pairing/state-pairing-repository.ts';
import { DeviceGrantService } from '../../../../daemon/lib/grants/devices.ts';
import { DeviceUnlockService } from '../../../../daemon/lib/grants/unlock.ts';
import {
  type PairingDeviceRecord,
  PairingDeviceRegistry,
  PairingService,
} from '../../../../daemon/lib/pairing/index.ts';
import {
  type CapabilityGrants,
  type CapabilityPresentation,
  type DaemonId,
  DevicesFile,
  FULL_DEVICE_GRANTS,
} from '../../../../daemon/lib/wire.ts';

const DAEMON_ID = `fy_daemon_${'a'.repeat(43)}` as DaemonId;
const TARGET = 'fy_device_id_aaaaaaaaaaaaaaaaaaaaaa';
const OTHER = 'fy_device_id_bbbbbbbbbbbbbbbbbbbbbb';
const KEY = Buffer.from([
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
const ROTATED_KEY = `${KEY.slice(0, -2)}Bg`;

/** The document's write, held until `release()` while armed; `failNext()` makes the next write fail. */
function gatedState(port: StatePort) {
  let held: Promise<void> | undefined;
  let release: () => void = () => undefined;
  let failing = false;
  const state = new Proxy(port, {
    get(target, property) {
      if (property === 'write')
        return async (...args: Parameters<StatePort['write']>) => {
          if (held !== undefined) await held;
          if (failing) {
            failing = false;
            throw new Error('the disk is full');
          }
          return await target.write(...args);
        };
      const value = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return {
    state,
    hold: () => {
      held = new Promise<void>(resolve => {
        release = resolve;
      });
    },
    release: () => {
      release();
      held = undefined;
    },
    failNext: () => {
      failing = true;
    },
  };
}

async function world(record: Partial<PairingDeviceRecord> = {}) {
  const folder = new MemoryStateFolder();
  const gate = gatedState(folder.port([DevicesFile]));
  const repository = new StatePairingRepository(gate.state);
  const opened = await repository.open({ daemonId: DAEMON_ID, daemonName: 'workstation' });
  const base = (id: string): PairingDeviceRecord => ({
    id,
    daemonId: DAEMON_ID,
    name: 'Browser device',
    platform: 'browser',
    createdAt: '2026-08-03T12:00:00.000Z',
    lastSeenAt: '2026-08-03T12:00:00.000Z',
    publicKey: KEY,
    grants: FULL_DEVICE_GRANTS,
    ...record,
  });
  await repository.add(base(TARGET));
  await repository.add(base(OTHER));
  const credentials = new PairingDeviceRegistry(
    DAEMON_ID,
    (await repository.list()).concat(opened.devices.slice(0, 0)),
  );
  const pairing = new PairingService({
    daemonId: DAEMON_ID,
    daemonName: 'workstation',
    reach: () => ({ advertisement: { kind: 'address', url: 'https://workstation.example.test', origin: 'operator' } }),
    carriers: { current: () => [] },
    clock: { now: () => Date.parse('2026-08-03T12:00:00.000Z') },
    cryptography: {} as never,
    devices: repository,
    credentials,
  } as never);
  const audit = {
    record: async () => undefined,
    recent: async () => ({ entries: [], unreadable: 0, truncated: false }),
  };
  const grants = new DeviceGrantService({
    devices: pairing,
    daemonWide: () => FULL_DEVICE_GRANTS,
    audit,
    clock: { nowMs: () => 0 },
    clientName: 'fy',
  });
  const unlock = new DeviceUnlockService({ devices: pairing, audit, clock: { nowMs: () => 0 } });
  /** What the file says now, read back through the real store. */
  const fileRecord = async (id: string): Promise<PairingDeviceRecord | undefined> =>
    (
      await new StatePairingRepository(folder.port([DevicesFile])).open({
        daemonId: DAEMON_ID,
        daemonName: 'workstation',
      })
    ).devices.find(device => device.id === id);
  return { gate, pairing, credentials, grants, unlock, fileRecord };
}

/** A governed device that is not the one changed: it may narrow, and may not turn another device's unlock off. */
const remote = (id: string): CapabilityPresentation => ({
  local: false,
  adminToken: false,
  actor: `device:${id}` as never,
  stepUp: true,
  deviceGrants: FULL_DEVICE_GRANTS,
});

/** The owner at the machine. */
const atHost: CapabilityPresentation = { local: true, adminToken: true, actor: 'fy' as never, stepUp: true };

/** A proof that counts how often it is taken. */
const proofs = () => {
  const taken = { count: 0 };
  return {
    taken,
    claim: () => {
      taken.count += 1;
      return true;
    },
  };
};

const settle = async (...runs: Promise<unknown>[]) => await Promise.allSettled(runs);

describe('a device’s permissions and unlock are changed one at a time, from what is true then', () => {
  it('two permission changes that start together both land: the second is made from what the first wrote', async () => {
    const { gate, grants, pairing, fileRecord } = await world();
    gate.hold();
    const first = grants.change(TARGET, { terminal: { use: false } }, remote(OTHER));
    const second = grants.change(TARGET, { browser: { use: false } }, remote(OTHER));
    gate.release();
    await settle(first, second);
    const expected: CapabilityGrants = {
      ...FULL_DEVICE_GRANTS,
      terminal: { use: false, configure: false },
      browser: { use: false, configure: false },
    };
    should(pairing.deviceGrants(TARGET)).deepEqual(expected);
    should((await fileRecord(TARGET))?.grants).deepEqual(expected);
  });

  it('a device’s unlock turned on and its form set to the phone, started together: the second is judged from the unlock that is on, and is refused', async () => {
    const { gate, unlock, pairing, fileRecord } = await world({ form: 'laptop', unlock: false });
    gate.hold();
    const first = unlock.change(TARGET, { unlock: true }, remote(OTHER), { deviceId: OTHER });
    const second = unlock.change(TARGET, { form: 'phone' }, remote(OTHER), { deviceId: OTHER });
    gate.release();
    const [one, two] = await settle(first, second);
    should(one?.status).equal('fulfilled');
    // In turn the second one takes the unlock OFF for another device with no passkey: refused, as it is when it starts alone.
    should(two?.status).equal('rejected');
    should((two as PromiseRejectedResult).reason).have.property('failure', 'forbidden');
    should([pairing.deviceForm(TARGET), pairing.deviceUnlock(TARGET)]).deepEqual(['laptop', true]);
    const onDisk = await fileRecord(TARGET);
    should([onDisk?.form, onDisk?.unlock]).deepEqual(['laptop', true]);
  });

  it('a refused change writes nothing, and the next one is worked out as if it had not been asked', async () => {
    const { unlock, pairing, fileRecord } = await world({ form: 'laptop', unlock: true });
    // The unlock off, for another device, with no passkey: refused before anything is written.
    await should(unlock.change(TARGET, { unlock: false }, remote(OTHER), { deviceId: OTHER })).be.rejected();
    should(pairing.deviceUnlock(TARGET)).equal(true);
    const done = await unlock.change(TARGET, { form: 'phone', unlock: true }, remote(OTHER), { deviceId: OTHER });
    should(done).equal('changed');
    should((await fileRecord(TARGET))?.form).equal('phone');
  });

  it('a write that fails leaves the file and the live registry as they were, and the chain goes on', async () => {
    const { gate, grants, pairing, fileRecord } = await world();
    gate.failNext();
    await should(grants.change(TARGET, { terminal: { use: false } }, remote(OTHER))).be.rejectedWith(
      'the disk is full',
    );
    should(pairing.deviceGrants(TARGET)).deepEqual(FULL_DEVICE_GRANTS);
    should((await fileRecord(TARGET))?.grants).deepEqual(FULL_DEVICE_GRANTS);
    should(await grants.change(TARGET, { terminal: { use: false } }, remote(OTHER))).equal('changed');
    should(pairing.deviceGrants(TARGET)?.terminal.use).equal(false);
  });

  it('a device revoked while a change waits for the write never comes back', async () => {
    const { gate, grants, pairing, credentials, fileRecord } = await world();
    gate.hold();
    const revoked = pairing.revokeDevice(TARGET);
    const change = grants.change(TARGET, { terminal: { use: false } }, remote(OTHER));
    gate.release();
    const [, changed] = await settle(revoked, change);
    should((changed as PromiseFulfilledResult<string>).value).equal('not-found');
    should(credentials.get(TARGET)).equal(undefined);
    should(await fileRecord(TARGET)).equal(undefined);
  });

  it('a key rotation that lands after a permission change does not put the permissions back in the live registry', async () => {
    const { gate, grants, pairing, fileRecord } = await world();
    gate.hold();
    const narrowed = grants.change(TARGET, { terminal: { use: false } }, remote(OTHER));
    const rotated = pairing.rotateDeviceKey(TARGET, ROTATED_KEY);
    gate.release();
    await settle(narrowed, rotated);
    should(pairing.deviceGrants(TARGET)?.terminal.use).equal(false);
    const onDisk = await fileRecord(TARGET);
    should(onDisk?.grants.terminal.use).equal(false);
    should(onDisk?.publicKey).equal(ROTATED_KEY);
  });

  describe('who asks is judged from what is true then, too', () => {
    const NONE = { use: false, configure: false };

    it('a device that lost a right while its request waited cannot turn it on again for itself', async () => {
      const { gate, grants, pairing, fileRecord } = await world();
      const proof = proofs();
      gate.hold();
      const lost = grants.change(OTHER, { terminal: { use: false } }, atHost);
      const again = grants.change(
        OTHER,
        { terminal: { use: true } },
        { ...remote(OTHER), freshStepUp: true },
        proof.claim,
      );
      gate.release();
      const [, refused] = await settle(lost, again);
      should((refused as PromiseRejectedResult).reason).have.property('failure', 'forbidden');
      should(pairing.deviceGrants(OTHER)?.terminal).deepEqual(NONE);
      should((await fileRecord(OTHER))?.grants.terminal).deepEqual(NONE);
      should(proof.taken.count).equal(0);
    });

    it('a device that lost a right while its request waited cannot give it to another device', async () => {
      const { gate, grants, pairing, fileRecord } = await world();
      await grants.change(TARGET, { terminal: { use: false } }, atHost);
      const proof = proofs();
      gate.hold();
      const lost = grants.change(OTHER, { terminal: { use: false } }, atHost);
      const give = grants.change(
        TARGET,
        { terminal: { use: true } },
        { ...remote(OTHER), freshStepUp: true },
        proof.claim,
      );
      gate.release();
      const [, refused] = await settle(lost, give);
      should((refused as PromiseRejectedResult).reason).have.property('failure', 'forbidden');
      should(pairing.deviceGrants(TARGET)?.terminal).deepEqual(NONE);
      should((await fileRecord(TARGET))?.grants.terminal).deepEqual(NONE);
      should(proof.taken.count).equal(0);
    });

    it('a device that lost the right to manage devices while its request waited changes nothing for others', async () => {
      const { gate, grants, pairing, fileRecord } = await world();
      await grants.change(TARGET, { terminal: { use: false } }, atHost);
      const proof = proofs();
      gate.hold();
      const lost = grants.change(OTHER, { pairing: { use: false } }, atHost);
      const give = grants.change(
        TARGET,
        { terminal: { use: true } },
        { ...remote(OTHER), freshStepUp: true },
        proof.claim,
      );
      gate.release();
      const [, refused] = await settle(lost, give);
      should((refused as PromiseRejectedResult).reason).have.property('failure', 'forbidden');
      should(pairing.deviceGrants(TARGET)?.terminal).deepEqual(NONE);
      should((await fileRecord(TARGET))?.grants.terminal).deepEqual(NONE);
      should(proof.taken.count).equal(0);
    });

    it('a device revoked while its own unlock change waited is not found: nothing written, no proof taken', async () => {
      const { gate, unlock, pairing, fileRecord } = await world({ form: 'laptop', unlock: true });
      const proof = proofs();
      gate.hold();
      const revoked = pairing.revokeDevice(OTHER);
      const off = unlock.change(
        OTHER,
        { unlock: false },
        { ...remote(OTHER), freshStepUp: true },
        { deviceId: OTHER },
        proof.claim,
      );
      gate.release();
      const [, answer] = await settle(revoked, off);
      should((answer as PromiseFulfilledResult<string>).value).equal('not-found');
      should(await fileRecord(OTHER)).equal(undefined);
      should(pairing.deviceUnlock(OTHER)).equal(undefined);
      should(proof.taken.count).equal(0);
    });

    it('a device revoked while its request waited holds nothing: refused, nothing written, no proof taken', async () => {
      const { gate, grants, pairing, fileRecord } = await world();
      await grants.change(TARGET, { terminal: { use: false } }, atHost);
      const proof = proofs();
      gate.hold();
      const revoked = pairing.revokeDevice(OTHER);
      const give = grants.change(
        TARGET,
        { terminal: { use: true } },
        { ...remote(OTHER), freshStepUp: true },
        proof.claim,
      );
      gate.release();
      const [, refused] = await settle(revoked, give);
      should((refused as PromiseRejectedResult).reason).have.property('failure', 'forbidden');
      should(pairing.deviceGrants(TARGET)?.terminal).deepEqual(NONE);
      should((await fileRecord(TARGET))?.grants.terminal).deepEqual(NONE);
      should(await fileRecord(OTHER)).equal(undefined);
      should(proof.taken.count).equal(0);
    });
  });
});
