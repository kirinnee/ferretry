/**
 * Accounts' policy entries (§7.1), copied from today's `runtime/mounts/{secrets (the /v1/accounts half),
 * sign-in-rules,secure-copy,input-requests (phone approvals)}.ts` and their audit rules. Gate owns the
 * vocabulary; these are references into it.
 */
import { auditKind, CAPABILITIES } from '@ferretry/core-gate/contract';
import type { AuditDeclaration, CapabilityDemand, GuardDeclaration } from '@ferretry/kernel/contract';

export const CAPABILITY = {
  secrets: CAPABILITIES.secrets,
  terminal: CAPABILITIES.terminal,
} as const;

export const USE = {
  secrets: { capability: CAPABILITY.secrets, axis: 'use' },
  terminal: { capability: CAPABILITY.terminal, axis: 'use' },
} as const satisfies Readonly<Record<string, CapabilityDemand>>;

export const CONFIGURE = {
  secrets: { capability: CAPABILITY.secrets, axis: 'configure' },
  terminal: { capability: CAPABILITY.terminal, axis: 'configure' },
} as const satisfies Readonly<Record<string, CapabilityDemand>>;

/**
 * A `secrets.configure` door that asks a passkey only where a plain `use` would (`promptsAsUse`): the grant (the
 * daemon-wide one and the device's own) still has to hold, and a ferret is still refused by the owner gate. Making a
 * password is such a door: the owner has just said yes on the amber "Replace the current password?" and the old one is
 * kept in history, so it is not a lasting act; a device with per-act confirmation off is not refused after that yes.
 */
export const CONFIGURE_PROMPTS_AS_USE = {
  secrets: { capability: CAPABILITY.secrets, axis: 'configure', promptsAsUse: true },
} as const satisfies Readonly<Record<string, CapabilityDemand>>;

export const NARROW = {
  secrets: { capability: CAPABILITY.secrets, axis: 'use', narrowing: true },
  terminal: { capability: CAPABILITY.terminal, axis: 'use', narrowing: true },
} as const satisfies Readonly<Record<string, CapabilityDemand>>;

export const NARROW_CONFIGURE = {
  secrets: { capability: CAPABILITY.secrets, axis: 'configure', narrowing: true },
} as const satisfies Readonly<Record<string, CapabilityDemand>>;

/** `agentTool`: every tool call is one `agent.tool` entry — the tool and ids, never a value. */
export const AUDIT = {
  agentTool: auditKind('agent.tool'),
  secretsChanged: auditKind('secrets.changed'),
  securityChanged: auditKind('security.changed'),
  /** A sign-in recovery pressed a provider's button or an account on its chooser (W-124 U7): ids and hosts, never a value. */
  signInRecovered: auditKind('accounts.sign-in-recovered'),
  /** Plan issuance and grant-agent lifecycle are distinct; neither claims that a ferret's SSH command succeeded. */
  sshPlanIssued: auditKind('accounts.ssh-plan-issued'),
  sshAgentStarted: auditKind('accounts.ssh-agent-started'),
  sshAgentEnded: auditKind('accounts.ssh-agent-ended'),
  sshAgentRefused: auditKind('accounts.ssh-agent-refused'),
  sshAgentExitUnconfirmed: auditKind('accounts.ssh-agent-exit-unconfirmed'),
} as const;

export const SKIP_READ = { skip: 'a read: it changes nothing' } as const satisfies AuditDeclaration;
export const SKIP_UNRECORDED = { skip: 'not kept in the audit log today' } as const satisfies AuditDeclaration;
/** Today the sign-in-rule service writes `security.changed` themselves, only when a rule really moves. */
export const SKIP_BY_SERVICE = {
  skip: 'the service records security.changed itself when a rule really changes',
} as const satisfies AuditDeclaration;
export const GUARD_NONE = {
  none: 'account names, places, ids and rule state only; every saved value stays sealed in the Vault',
} as const satisfies GuardDeclaration;
