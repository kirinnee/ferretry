import type { StatePort } from '@ferretry/kernel/contract';
import { type DaemonId, HeldDevicesFile } from '../../lib/wire.ts';
import { DeviceKeySchema } from '../../lib/proof/device-proof.ts';
import type { PairingDeviceRecord } from '../../lib/pairing/index.ts';

/** Where the devices that are held to tags are kept, apart from every other device. */
export interface HeldDevices {
  /** The held devices, or `undefined` when they cannot be told: then none of them is known, and none is written over. */
  read(daemonId: DaemonId): Promise<readonly PairingDeviceRecord[] | undefined>;
  write(daemonId: DaemonId, records: readonly PairingDeviceRecord[]): Promise<void>;
}

/**
 * The held devices in a file of their own (`held-devices.json`, {@link HeldDevicesFile} says why). A file that is there and
 * gives nothing is a damaged one, and one of another machine's identity is not ours: both SHUT the devices in it.
 */
export class StateHeldDevices implements HeldDevices {
  constructor(private readonly state: Pick<StatePort, 'read' | 'write' | 'version'>) {}

  async read(daemonId: DaemonId): Promise<readonly PairingDeviceRecord[] | undefined> {
    if ((await this.state.version(HeldDevicesFile)) === undefined) return [];
    const read = await this.state.read(HeldDevicesFile);
    if (!read.ok || read.value === undefined || read.value.daemonId !== daemonId) return undefined;
    const { devices } = read.value;
    const usable =
      new Set(devices.map(device => device.id)).size === devices.length &&
      devices.every(device => DeviceKeySchema.safeParse(device.publicKey).success);
    return usable ? devices : undefined;
  }

  async write(daemonId: DaemonId, records: readonly PairingDeviceRecord[]): Promise<void> {
    await this.state.write(HeldDevicesFile, {
      format: 1,
      daemonId,
      devices: records.map(record => {
        DeviceKeySchema.parse(record.publicKey);
        return { ...record, heldTo: [...(record.heldTo ?? [])] } as never;
      }),
    });
  }
}
