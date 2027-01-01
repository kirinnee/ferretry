import type { OwnerValues } from './owner-values.ts';
import { type CapabilityDemand, definePort, defineEvent } from '@ferretry/kernel/contract';
import { z } from 'zod';
import type { AuditDraft } from './audit.ts';
import type { GateConfig } from './gate-config.ts';
import { CAPABILITY_NOUNS, type GrantRefusal, coreCapabilityName } from './policy.ts';

/**
 * What other subsystems may ask Gate (§7.4): record an audit entry, and read the policy in effect. Admission itself
 * is the kernel-bound `AdmissionPort` (re-exported from this contract); nothing here can admit a call.
 */
export interface GateApi {
  readonly ownerValues?: OwnerValues;
  /** Appends one record to `audit.jsonl`. Names and ids only; Gate stamps the time. */
  audit(draft: AuditDraft): Promise<void>;
  /** Appends THIS entry now, without folding/deferment. True only after append; failure rejects. */
  auditNow(draft: AuditDraft): Promise<boolean>;
  /** The `gate.yaml` in effect (its last good version), or `undefined` when undetermined: read as a refusal. */
  policy(): GateConfig | undefined;
  /**
   * The ids of the linked Tail hosts Gate knows now (a read: ids only, never a key or a name), or `undefined` when it cannot say.
   * It lets a consumer that kept a host id settle what it missed while it was not listening for {@link HostRevoked}.
   */
  knownHosts?(): Promise<readonly string[] | undefined>;
}

export const GatePort = definePort<GateApi>('gate');

/** The policy in effect changed (`gate.yaml` accepted, a held loosening confirmed). A wake-up; read `policy()`. */
export const GatePolicyChanged = defineEvent('gate.policy-changed', z.strictObject({ generation: z.number().int() }));

/**
 * A linked Tail host was revoked: its record is gone and its links have been told. Published once per revoke, and when a
 * new local host replaces the old one. A consumer that listens may miss it (the daemon stopped between the two), so it also
 * reads {@link GateApi.knownHosts} at start.
 */
export const HostRevoked = defineEvent('gate.host-revoked', z.strictObject({ host: z.string().min(1).max(64) }));

/** What a device that only reads and chats is told at a door that decides something. The Board's own handlers and the app say the same words. */
export const LIMITED_DEVICE_WORDS = 'This device can read and chat. Answer on another one, or at the computer.';

/** Today's `describeGrantRefusal`: the sentence a refused governed call carries. */
export function describeGrantRefusal(
  demand: CapabilityDemand,
  refusal: Exclude<GrantRefusal, 'granted'>,
  clientName: string,
): string;
export function describeGrantRefusal(
  demand: CapabilityDemand,
  refusal: GrantRefusal,
  clientName: string,
): string | undefined;
export function describeGrantRefusal(
  demand: CapabilityDemand,
  refusal: GrantRefusal,
  clientName: string,
): string | undefined {
  if (refusal === 'granted') return undefined;
  const name: string = demand.capability;
  const core = coreCapabilityName(demand.capability);
  const noun = demand.noun ?? (core === undefined ? name : CAPABILITY_NOUNS[core]);
  if (refusal === 'undetermined')
    return `this daemon cannot say what it is allowed to do with ${noun}, so it is doing nothing with it. Its grant document could not be read as a complete decision — run \`${clientName} config read gate.yaml\` on the host to see and repair it.`;
  // A door that only a device which may do more than read and chat gets through: say so in the words the person reads. (A machine-wide
  // "no" is the operator's, not the device's: it keeps its own words below.)
  if (demand.grantOnly === true && refusal === 'device-not-granted') return demand.limitedWords ?? LIMITED_DEVICE_WORDS;
  if (refusal === 'not-granted')
    return demand.axis === 'use'
      ? `the operator of this machine has not granted the UI the use of ${noun}. Grant it on the host with \`${clientName} daemon config set ${name} --use\`.`
      : `the operator of this machine has not granted the UI permission to change the settings for ${noun}. Grant it on the host with \`${clientName} daemon config set ${name} --configure\`.`;
  if (refusal === 'device-not-granted')
    return `this device has not been given ${demand.axis === 'use' ? 'the use of' : 'permission to change the settings for'} ${noun}. Grant it at the machine with \`${clientName} device grant <device> ${name} --${demand.axis}\`, or from a device that holds it and may manage devices.`;
  return demand.axis === 'use'
    ? `using ${noun} needs a passkey confirmation from this device.`
    : `changing the settings for ${noun} needs a passkey confirmation from this device.`;
}
