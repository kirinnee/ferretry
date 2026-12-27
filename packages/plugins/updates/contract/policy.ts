/**
 * Updates' policy entries (§7.1), copied from today's `runtime/mounts/{daemon-update,update}.ts` and
 * their audit rules: updating runs new code on the machine, so it is kept as a change to the machine's security.
 */
import type { AuditDeclaration, CapabilityDemand, GuardDeclaration } from '@ferretry/kernel/contract';
import { auditKind, CAPABILITIES, cap } from '@ferretry/core-gate/contract';

export const CAPABILITY = {
  fleet: CAPABILITIES.fleet,
} as const;

export const USE = {
  fleet: { capability: CAPABILITY.fleet, axis: 'use' },
} as const satisfies Readonly<Record<string, CapabilityDemand>>;

export const CONFIGURE = {
  fleet: { capability: CAPABILITY.fleet, axis: 'configure' },
} as const satisfies Readonly<Record<string, CapabilityDemand>>;

/**
 * The right to press "Update now" (the owner, 2026-12-26: no passkey, also while this device is locked). It is the grant to configure
 * this computer and nothing else is asked: a device that only reads and chats is refused by it. It is enough because the press carries
 * nothing: it puts in the newest official build and can do nothing more. Every other act here keeps {@link CONFIGURE} and its passkey.
 */
export const PRESS_UPDATE = cap('fleet', 'configure', {
  grantOnly: true,
  limitedWords: 'This device can read and chat. Update from another one, or at the computer.',
});

export const AUDIT = {
  securityChanged: auditKind('security.changed'),
  /** A press on "Update now" that went through (docs/audit.md). A press that was refused is recorded as `security.changed`, never as this. */
  updateStarted: auditKind('update.started'),
} as const;

export const SKIP_READ = { skip: 'a read: it changes nothing' } as const satisfies AuditDeclaration;
export const GUARD_NONE = {
  none: 'versions, install methods and update reports only; no pane, page or vault text',
} as const satisfies GuardDeclaration;
