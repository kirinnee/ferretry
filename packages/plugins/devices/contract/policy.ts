import { auditKind, CAPABILITIES } from '@ferretry/core-gate/contract';
import type { CapabilityDemand } from '@ferretry/kernel/contract';

/**
 * Every phone route asks the `device` grant (docs/grants.md): **use** sees a phone and drives it (the stream, the text tree,
 * take over and hand back), **configure** manages which phones are running (open, close). Both sit behind the passkey unlock
 * for a governed device, because a phone holds whatever apps are signed in on it.
 */
export const USE_DEVICE = { capability: CAPABILITIES.device, axis: 'use' } as const satisfies CapabilityDemand;
export const CONFIGURE_DEVICE = {
  capability: CAPABILITIES.device,
  axis: 'configure',
} as const satisfies CapabilityDemand;

/** Names and ids only (docs/audit.md): who opened, closed or took over which phone, never a picture or a tree. */
export const PHONE_AUDIT = {
  opened: auditKind('phone.opened'),
  closed: auditKind('phone.closed'),
  control: auditKind('phone.control'),
} as const;
