/**
 * Registries' policy entries (§7.1), copied from today's `runtime/mounts/{shared-registries,registry-members,registry-links,
 * registry-installs}.ts`, the member routes of `registry-members/shared-routes.ts`, and their audit
 * rules. Gate owns the vocabulary; these are references into it.
 */
import { auditKind, CAPABILITIES } from '@ferretry/core-gate/contract';
import type { AuditDeclaration, CapabilityDemand, GuardDeclaration } from '@ferretry/kernel/contract';

export const CAPABILITY = {
  filesystem: CAPABILITIES.filesystem,
  fleet: CAPABILITIES.fleet,
  sharing: CAPABILITIES.sharing,
} as const;

export const USE = {
  filesystem: { capability: CAPABILITY.filesystem, axis: 'use' },
  fleet: { capability: CAPABILITY.fleet, axis: 'use' },
  sharing: { capability: CAPABILITY.sharing, axis: 'use' },
} as const satisfies Readonly<Record<string, CapabilityDemand>>;

export const CONFIGURE = {
  filesystem: { capability: CAPABILITY.filesystem, axis: 'configure' },
  fleet: { capability: CAPABILITY.fleet, axis: 'configure' },
  sharing: { capability: CAPABILITY.sharing, axis: 'configure' },
} as const satisfies Readonly<Record<string, CapabilityDemand>>;

export const NARROW = {
  sharing: { capability: CAPABILITY.sharing, axis: 'use', narrowing: true },
} as const satisfies Readonly<Record<string, CapabilityDemand>>;

export const AUDIT = {
  registryChanged: auditKind('registry.changed'),
  registryExported: auditKind('registry.exported'),
  registryPublicChanged: auditKind('registry.public.changed'),
  registryLinkChanged: auditKind('registry.link.changed'),
  registryLinkCopied: auditKind('registry.link.copied'),
  registryLinkEnded: auditKind('registry.link.ended'),
  registryLinkMinted: auditKind('registry.link.minted'),
  registryLinkMoved: auditKind('registry.link.moved'),
  registryMemberRegistryRemoved: auditKind('registry.member.registry-removed'),
  registryMemberJoined: auditKind('registry.member.joined'),
  registryMemberKeyRemoved: auditKind('registry.member.key-removed'),
  registryMemberPasskeyAdded: auditKind('registry.member.passkey-added'),
  registryMemberRenamed: auditKind('registry.member.renamed'),
  registryMemberRevoked: auditKind('registry.member.revoked'),
  registryMemberUnlocked: auditKind('registry.member.unlocked'),
  registryShareEnded: auditKind('registry.share.ended'),
  registryShareMinted: auditKind('registry.share.minted'),
  registryShareNewPasskeyCleared: auditKind('registry.share.new-passkey-cleared'),
  registryShareNewPasskeyMarked: auditKind('registry.share.new-passkey-marked'),
  fleetConfigured: auditKind('fleet.configured'),
} as const;

export const SKIP_READ = { skip: 'a read: it changes nothing' } as const satisfies AuditDeclaration;
export const SKIP_UNRECORDED = { skip: 'not kept in the audit log today' } as const satisfies AuditDeclaration;
export const GUARD_NONE = {
  none: 'signed registry documents, ids and member labels only; no stored secret value',
} as const satisfies GuardDeclaration;
