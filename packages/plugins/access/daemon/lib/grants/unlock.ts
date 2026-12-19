import { type CapabilityPresentation, type DeviceForm, type DeviceUnlockPatch, formStartsUnlocked } from '../wire.ts';
import { GrantError } from './service.ts';
import { isGovernedCaller } from './policy.ts';
import type { GrantAuditPort, GrantClock } from './types.ts';

/** Where each paired device's form and unlock are held. `PairingService` satisfies it structurally. */
interface DeviceUnlockStore {
  /** Whether the machine asks the device to unlock now, or nothing for a device that is unknown or revoked. */
  deviceUnlock(deviceId: string): boolean | undefined;
  deviceForm(deviceId: string): DeviceForm | undefined;
  /** Records a change, reporting whether the device was still there to change. */
  setDeviceUnlock(deviceId: string, form: DeviceForm, unlock: boolean): Promise<boolean>;
}

export interface DeviceUnlockDeps {
  readonly devices: DeviceUnlockStore;
  readonly audit: GrantAuditPort;
  readonly clock: GrantClock;
  /** Told after every change, so streams admitted under the old answer are asked again. */
  readonly changed?: () => void;
}

/** What one change ended as: `loosened` spent the caller's fresh passkey (or was the owner's, at the machine). */
export type DeviceUnlockOutcome = 'changed' | 'loosened' | 'not-found';

/**
 * Changing ONE paired device's unlock and form (owner ruling 2026-12-17; `docs/grants.md`, "The unlock, per device").
 *
 * ## THE RULE
 *
 * Turning the unlock OFF is a LOOSENING: it takes a person off the machine's door. A form change that ends with the
 * unlock off (laptop → phone, naming no unlock) is the same loosening. Turning it ON — or leaving it as it is — is
 * free, for any governed caller, as every narrowing is.
 *
 * ## WHO MAY LOOSEN
 *
 * At the machine, anybody (it already has the machine, B4), for any device. Remotely, ONLY A DEVICE FOR ITSELF, and
 * only with a passkey proved for the act (`widen-device`): a stolen phone must not be able to lower another device's
 * door, and cannot lower its own without the passkey. The proof is CLAIMED right before the write, so one confirmation
 * buys one change.
 *
 * It judges first and writes after: a refused change leaves nothing half done.
 */
export class DeviceUnlockService {
  constructor(private readonly deps: DeviceUnlockDeps) {}

  async change(
    deviceId: string,
    patch: DeviceUnlockPatch,
    presentation: CapabilityPresentation,
    caller: { readonly deviceId?: string },
    claimFresh: () => boolean = () => false,
  ): Promise<DeviceUnlockOutcome> {
    const currentUnlock = this.deps.devices.deviceUnlock(deviceId);
    const currentForm = this.deps.devices.deviceForm(deviceId);
    if (currentUnlock === undefined || currentForm === undefined) return 'not-found';
    const form = patch.form ?? currentForm;
    // A form that CHANGES takes its own starting unlock unless the patch says one; the same form leaves it alone.
    const unlock = patch.unlock ?? (form !== currentForm ? formStartsUnlocked(form) : currentUnlock);
    if (form === currentForm && unlock === currentUnlock) return 'changed';
    const loosens = currentUnlock && !unlock;
    if (loosens && isGovernedCaller({ loopback: presentation.local })) {
      if (caller.deviceId !== deviceId)
        throw new GrantError(
          'forbidden',
          "a device's unlock can only be turned off from the machine itself, or by that device with its own passkey. Do it at the machine, or on that device.",
        );
      if (!claimFresh())
        throw new GrantError(
          'widen-step-up-required',
          'turning off the unlock needs a passkey confirmation for it, from this device.',
        );
    }
    if (!(await this.deps.devices.setDeviceUnlock(deviceId, form, unlock))) return 'not-found';
    this.deps.changed?.();
    // AFTER the write, so a record never claims a change that did not reach the document.
    await this.deps.audit.record({
      actor: presentation.actor,
      changes: [`${deviceId}/unlock=${unlock ? 'on' : 'off'}`, `${deviceId}/form=${form}`],
      at: new Date(this.deps.clock.nowMs()).toISOString(),
    });
    return loosens ? 'loosened' : 'changed';
  }
}
