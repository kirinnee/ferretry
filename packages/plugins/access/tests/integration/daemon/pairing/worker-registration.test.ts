import { describe, it } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import should from 'should';
import { StatePairingRepository } from '../../../../daemon/adapters/pairing/state-pairing-repository.ts';
import { AuditedPairingService, PairingDeviceRegistry } from '../../../../daemon/lib/pairing/index.ts';
import { type DaemonId, DevicesFile, NO_DEVICE_GRANTS } from '../../../../daemon/lib/wire.ts';

/**
 * A WORKER REGISTERS THROUGH THE REAL STATE FILE (docs/pairing.md, "Workers"): a worker code is redeemed, the record
 * lands in `devices.json` as platform `worker` with every grant off, the security log gets a `worker.registered` line,
 * and a daemon that boots again reads the same record back.
 */

const DAEMON_ID = `fy_daemon_${'a'.repeat(43)}` as DaemonId;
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

async function boot(folder: MemoryStateFolder, now: { ms: number }) {
  const repository = new StatePairingRepository(folder.port([DevicesFile]));
  const opened = await repository.open({ daemonId: DAEMON_ID, daemonName: 'workstation' });
  const credentials = new PairingDeviceRegistry(DAEMON_ID, opened.devices);
  const lines: { event: string; subject?: string; detail?: unknown }[] = [];
  let sequence = 0;
  const service = new AuditedPairingService(
    {
      daemonId: DAEMON_ID,
      daemonName: 'workstation',
      reach: () => ({
        advertisement: { kind: 'address', url: 'https://workstation.example.test', origin: 'operator' },
      }),
      carriers: { current: () => [{ kind: 'direct', url: 'https://workstation.example.test' }] },
      clock: { now: () => now.ms },
      cryptography: {
        pairingCode: () => '7F3K-Q2ND',
        pairingId: () => `fy_pair_${'b'.repeat(22)}`,
        deviceId: () => {
          sequence += 1;
          return `fy_device_id_${String(sequence).padStart(22, 'w')}`;
        },
      },
      devices: repository,
      credentials,
    },
    {
      log: async draft => {
        lines.push(draft as never);
      },
      alert: { newDevicePaired: async () => undefined },
      failures: () => undefined,
    },
  );
  return { service, lines, document: () => folder.raw(DevicesFile) };
}

describe('registering a worker through the real devices file', () => {
  it('W19 keeps platform worker with every grant off across a restart, and writes one worker.registered line', async () => {
    const folder = new MemoryStateFolder();
    const now = { ms: Date.parse('2026-12-18T12:00:00.000Z') };
    const first = await boot(folder, now);
    first.service.mint('full', 'laptop', 'worker');

    const redeemed = await first.service.redeemInSession(
      { code: '7F3K-Q2ND', deviceName: 'build box', deviceKey: DEVICE_KEY, prove: async () => true },
      { kind: 'relay' },
    );
    const second = await boot(folder, now);

    should(redeemed.kind).equal('paired');
    should(first.lines.map(line => line.event)).deepEqual(['worker.registered']);
    const stored = JSON.parse(String(first.document()));
    should(stored.devices).have.length(1);
    should(stored.devices[0].platform).equal('worker');
    should(stored.devices[0].grants).deepEqual(NO_DEVICE_GRANTS);
    should((await second.service.devices()).map(device => device.platform)).deepEqual(['worker']);
    should(second.service.deviceGrants(stored.devices[0].id)).deepEqual(NO_DEVICE_GRANTS);
  });

  it('W20 removes a worker from the file on revoke and writes worker.revoked; the browser records beside it are untouched', async () => {
    const folder = new MemoryStateFolder();
    const now = { ms: Date.parse('2026-12-18T12:00:00.000Z') };
    const booted = await boot(folder, now);
    booted.service.mint('full', 'laptop', 'worker');
    await booted.service.redeemInSession(
      { code: '7F3K-Q2ND', deviceName: 'build box', deviceKey: DEVICE_KEY, prove: async () => true },
      { kind: 'relay' },
    );
    booted.service.mint();
    await booted.service.redeemInSession(
      { code: '7F3K-Q2ND', deviceName: 'phone', deviceKey: DEVICE_KEY, prove: async () => true },
      { kind: 'relay' },
    );
    const [workerId] = JSON.parse(String(booted.document())).devices.map((device: { id: string }) => device.id);

    const removed = await booted.service.revokeDevice(String(workerId), 'device:someone');

    should(removed).be.true();
    should(
      JSON.parse(String(booted.document())).devices.map((device: { platform: string }) => device.platform),
    ).deepEqual(['browser']);
    should(booted.lines.map(line => line.event)).deepEqual(['worker.registered', 'device.paired', 'worker.revoked']);
  });
});
