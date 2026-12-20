import { auditKind, cap, STEP_UP_ACTS } from '@ferretry/core-gate/contract';
import type { AuditDeclaration, GuardDeclaration } from '@ferretry/kernel/contract';

/**
 * WHO MAY DO WHAT (docs/code-plugins.md, "Approval").
 *
 * APPROVING is `fleet.configure`, a person's act (`caller: 'person'`: a ferret is refused before any handler runs).
 * Why not a new `plugins` capability: Gate's capability list is closed and every grant surface lists it, so a tenth
 * capability would touch Gate, the grants page and every device's record for one act. Approving already lands where
 * the owner's other configure acts do: a governed device must hold `fleet.configure` and have UNLOCKED the machine with
 * a passkey, and when the owner turned on a per-act step-up it is asked here too. It is the same wall that guards a
 * login, a profile or a runtime, which also decide what code a ferret runs and with which secrets.
 *
 * AND A PASSKEY FOR THIS ONE YES, WHATEVER THE UNLOCK SAYS (owner ruling 2026-12-17): approving is a lasting act, because
 * what runs is code with the owner's rights. It claims a fresh `approve-plugin` proof bound to `<plugin id>@<the hash the
 * owner read>`, asked of EVERY caller (the machine's admin token too: there is no `fy plugin approve`), so turning the
 * unlock off, or never turning on the per-act step-up, leaves it asking.
 */
export const APPROVE_PLUGIN = STEP_UP_ACTS.approvePlugin;
export const CONFIGURE_FLEET = cap('fleet', 'configure');
export const USE_FLEET = cap('fleet', 'use');

export const PLUGIN_AUDIT = {
  approved: auditKind('plugin.approved'),
  rejected: auditKind('plugin.rejected'),
  parked: auditKind('plugin.parked'),
  removed: auditKind('plugin.removed'),
} as const;

export const SKIP_READ = { skip: 'a read: it changes nothing' } as const satisfies AuditDeclaration;
export const SKIP_STARTER = {
  skip: 'writes a starter folder that runs nothing until the owner approves it; the approval is what is recorded',
} as const satisfies AuditDeclaration;
export const SKIP_PROXY = {
  skip: 'the plugin is the owner approved; what it does is its own to record. Plugin Host records its approval, rejection, parking and removal',
} as const satisfies AuditDeclaration;

export const GUARD_NONE = {
  none: 'plugin ids, versions, hashes, hook points and the owner’s own plugin source; no pane, page or vault text',
} as const satisfies GuardDeclaration;
export const GUARD_LOGS = {
  none: 'a plugin’s own output lines, for the owner only; a plugin the owner approved runs with the owner’s rights, so what it prints is the owner’s to read',
} as const satisfies GuardDeclaration;
export const GUARD_PROXY = {
  none: 'the answer is the approved plugin’s own; the owner approved a plugin that runs with their rights, and the secret store is not reachable through this route',
} as const satisfies GuardDeclaration;
