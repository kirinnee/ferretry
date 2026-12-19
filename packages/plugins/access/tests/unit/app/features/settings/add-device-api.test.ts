import { describe, it } from 'bun:test';
import { InstantSchema } from '@ferretry/std';
import {
  CAPABILITY_NAMES,
  type CapabilityGrant,
  type CapabilityGrants,
  type CapabilityName,
} from '@ferretry/core-gate/contract';
import type { PairedDevicesView, PairingCodeMintResponse, PairingId } from '../../../../../contract/index.ts';
import should from 'should';
import {
  changeDeviceGrants,
  changeDeviceUnlock,
  mintPairingCode,
  PAIRED_DEVICES_PATH,
  PAIRING_CODE_PATH,
  type PairingClient,
  pairingFailure,
  readPairedDevices,
  revokePairedDevice,
  revokePairingCode,
} from '../../../../../app/features/settings/add-device-api.ts';

const DAEMON_ID = `fy_daemon_${'a'.repeat(43)}`;
const PAIRING_ID = `fy_pair_${'b'.repeat(22)}` as PairingId;
const DEVICE_ID = `fy_device_id_${'c'.repeat(22)}`;

const minted: PairingCodeMintResponse = {
  pairingId: PAIRING_ID,
  code: '7F3K-Q2ND',
  ttlSeconds: 120,
  expiresAt: InstantSchema.parse('2026-08-03T12:02:00.000Z'),
  daemonId: DAEMON_ID,
  daemonName: 'workstation',
  daemonUrl: 'https://workstation.example.test',
  pairUrl: `https://ferretry.pages.dev/pair#v1;url=https%3A%2F%2Fworkstation.example.test;code=7F3K-Q2ND;fp=${DAEMON_ID}`,
  reach: 'any-device',
  grants: 'full',
};

const grantsOf = (held: Partial<Record<CapabilityName, Partial<CapabilityGrant>>> = { fleet: { use: true } }) =>
  Object.fromEntries(
    CAPABILITY_NAMES.map(capability => [capability, { use: false, configure: false, ...held[capability] }]),
  ) as CapabilityGrants;

const devices: PairedDevicesView = {
  devices: [
    {
      id: DEVICE_ID,
      name: 'Pixel 8',
      platform: 'browser',
      createdAt: InstantSchema.parse('2026-08-01T09:00:00.000Z'),
      lastSeenAt: InstantSchema.parse('2026-08-03T11:00:00.000Z'),
      idleExpiresAt: InstantSchema.parse('2026-12-31T00:00:00.000Z'),
      grants: grantsOf(),
    },
  ],
  hostLocal: true,
  thisDeviceId: DEVICE_ID,
  mayWiden: grantsOf({ terminal: { use: true } }),
};

interface Call {
  readonly path: string;
  readonly init: RequestInit | undefined;
}

/** A client that records what was asked of it and answers with whatever the test supplies. */
function recording(answer: unknown): { readonly client: PairingClient; readonly calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    client: {
      request: async (path, schema, init) => {
        calls.push({ path, init });
        return schema.parse(answer);
      },
    },
  };
}

describe('the pairing routes', () => {
  it('mints with the bodyless contract the daemon enforces', () => {
    // The redeeming device names ITSELF, so there is nothing for this end to send. The request schema is
    // strict, so a field invented here would be refused rather than ignored.
    // Arrange
    const { client, calls } = recording(minted);

    // Act, Assert
    return mintPairingCode(client, 'laptop').then(response => {
      should(response).deepEqual(minted);
      should(calls).have.length(1);
      should(calls[0]?.path).equal(PAIRING_CODE_PATH);
      should(calls[0]?.init?.method).equal('POST');
      // The MINTER says what the device is; the redeeming device's own word is never read.
      should(calls[0]?.init?.body).equal('{"form":"laptop"}');
    });
  });

  it('revokes a code by its pairing id, so the code itself never enters a URL', () => {
    // A URL reaches every access log in the path. A revoke keyed by the code would write the code
    // somewhere it outlives its two minutes.
    // Arrange
    const { client, calls } = recording({ pairingId: PAIRING_ID, status: 'expired', expiresAt: minted.expiresAt });

    // Act, Assert
    return revokePairingCode(client, PAIRING_ID).then(status => {
      should(status.status).equal('expired');
      should(calls[0]?.path).equal(`${PAIRING_CODE_PATH}/${PAIRING_ID}`);
      should(calls[0]?.path).not.containEql(minted.code);
      should(calls[0]?.init?.method).equal('DELETE');
    });
  });

  it('reads the device list, and the parsed view carries no digest to leak', async () => {
    // Arrange
    const { client, calls } = recording({
      ...devices,
      devices: [{ ...devices.devices[0], tokenHash: 'h'.repeat(43) }],
    });

    // Act, Assert — the schema is strict, so a daemon that volunteered a digest is refused here rather
    // than rendered. That is the property, and it belongs at the boundary rather than in a renderer.
    await should(readPairedDevices(client)).be.rejected();
    should(calls[0]?.path).equal(PAIRED_DEVICES_PATH);
  });

  it('answers a device revoke with the remaining list rather than a bare acknowledgement', () => {
    // A screen that guessed at the new state is how a revoked device stays visible, or a surviving one
    // disappears.
    // Arrange
    const remaining: PairedDevicesView = { devices: [], hostLocal: true, mayWiden: grantsOf() };
    const { client, calls } = recording(remaining);

    // Act, Assert
    return revokePairedDevice(client, DEVICE_ID).then(view => {
      should(view).deepEqual(remaining);
      should(calls[0]?.path).equal(`${PAIRED_DEVICES_PATH}/${DEVICE_ID}`);
      should(calls[0]?.init?.method).equal('DELETE');
    });
  });

  it('changes one device’s grants with a PATCH carrying exactly the partial patch, and answers the whole list', async () => {
    // The patch is partial so a stale tab cannot revert an axis it never looked at, and the answer is
    // the whole view so a screen never has to guess the new state.
    // Arrange
    const widened: PairedDevicesView = {
      ...devices,
      devices: [{ ...devices.devices[0], grants: grantsOf({ fleet: { use: true }, terminal: { use: true } }) }],
    } as PairedDevicesView;
    const { client, calls } = recording(widened);

    // Act
    const view = await changeDeviceGrants(client, DEVICE_ID, { terminal: { use: true } });

    // Assert
    should(view).deepEqual(widened);
    should(calls[0]?.path).equal(`/v1/pair/devices/${DEVICE_ID}/grants`);
    should(calls[0]?.init?.method).equal('PATCH');
    should(JSON.parse(String(calls[0]?.init?.body))).deepEqual({ terminal: { use: true } });
  });

  it('changes one device’s unlock against its own route, sending only the fields named', async () => {
    // Arrange
    const { client, calls } = recording(devices);

    // Act
    const view = await changeDeviceUnlock(client, DEVICE_ID, { unlock: false });

    // Assert
    should(view).deepEqual(devices);
    should(calls[0]?.path).equal(`/v1/pair/devices/${DEVICE_ID}/unlock`);
    should(calls[0]?.init?.method).equal('PATCH');
    should(JSON.parse(String(calls[0]?.init?.body))).deepEqual({ unlock: false });
    await should(changeDeviceUnlock(client, DEVICE_ID, {})).be.rejected();
    should(calls).have.length(1);
  });

  it('refuses to send an empty or unknown patch rather than leaving the daemon to', async () => {
    // Arrange
    const { client, calls } = recording(devices);

    // Act, Assert
    await should(changeDeviceGrants(client, DEVICE_ID, {})).be.rejected();
    await should(changeDeviceGrants(client, DEVICE_ID, { sudo: { use: true } } as never)).be.rejected();
    should(calls).be.empty();
  });

  it('reads a failure’s code structurally, so a wrapped error is not downgraded', () => {
    // The daemon distinguishes "the operator said no" from "nothing answered" by code, and the code is
    // read off the value rather than by instance check: a transport wrapper that preserves the field
    // must not be reported as an unknown error.
    // Arrange
    const refusal = Object.assign(new Error('the operator has not granted this'), { code: 'grant_not_granted' });

    // Act, Assert
    should(pairingFailure(refusal)).deepEqual({
      message: 'the operator has not granted this',
      code: 'grant_not_granted',
    });
    should(pairingFailure(new Error('network down'))).deepEqual({ message: 'network down' });
    should(pairingFailure('not an error')).deepEqual({ message: 'not an error' });
    should(pairingFailure(null)).deepEqual({ message: 'null' });
  });
});
