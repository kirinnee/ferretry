import { type CapabilityPresentation, type DeviceForm, type DeviceUnlockPatch, formStartsUnlocked } from '../wire.ts';
import { GrantError } from './service.ts';
import { isGovernedCaller } from './policy.ts';
import type { GrantAuditPort, GrantClock } from './types.ts';

/** What the machine holds of one device's unlock: its form and whether it asks to unlock. */
interface UnlockState {
  readonly form: DeviceForm;
  readonly unlock: boolean;
}

/** Where each paired device's form and unlock are held. `PairingService` satisfies it structurally. */
interface DeviceUnlockStore {
  /** Whether the machine asks the device to unlock now, or nothing for a device that is unknown or revoked. */
  deviceUnlock(deviceId: string): boolean | undefined;
  deviceForm(deviceId: string): DeviceForm | undefined;
  /**
   * Changes the device's form and unlock INSIDE the document's write chain: `make` is handed what is true in that turn and
   * answers the new state (`undefined`: no change, nothing written; a throw: nothing written). Answers before and after,
   * or nothing for a device that is not there (unknown, or revoked meanwhile).
   */
  changeDeviceUnlock(
    deviceId: string,
    make: (current: UnlockState) => UnlockState | undefined,
  ): Promise<{ readonly before: UnlockState; readonly after: UnlockState } | undefined>;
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
 * It judges first and writes after, and BOTH happen in the document's write chain, from the state that is true in that turn
 * (two changes that start together are worked out one after the other, the second from what the first wrote): a refused
 * change leaves nothing half done. The passkey proof is claimed last, right before the write and only for a change that
 * every other rule allows, as before: a refusal never takes it, and a write that then fails has spent it.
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
    // A cheap answer for a device that is not there; what is judged and changed is read again inside the chain.
    if (this.deps.devices.deviceUnlock(deviceId) === undefined || this.deps.devices.deviceForm(deviceId) === undefined)
      return 'not-found';
    const written = await this.deps.devices.changeDeviceUnlock(deviceId, current => {
      const form = patch.form ?? current.form;
      // A form that CHANGES takes its own starting unlock unless the patch says one; the same form leaves it alone.
      const unlock = patch.unlock ?? (form !== current.form ? formStartsUnlocked(form) : current.unlock);
      if (form === current.form && unlock === current.unlock) return undefined;
      if (current.unlock && !unlock && isGovernedCaller({ loopback: presentation.local })) {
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
      return { form, unlock };
    });
    if (written === undefined) return 'not-found';
    const { before, after } = written;
    if (before.form === after.form && before.unlock === after.unlock) return 'changed';
    const loosens = before.unlock && !after.unlock;
    this.deps.changed?.();
    // AFTER the write, so a record never claims a change that did not reach the document.
    await this.deps.audit.record({
      actor: presentation.actor,
      changes: [`${deviceId}/unlock=${after.unlock ? 'on' : 'off'}`, `${deviceId}/form=${after.form}`],
      at: new Date(this.deps.clock.nowMs()).toISOString(),
    });
    return loosens ? 'loosened' : 'changed';
  }
}
