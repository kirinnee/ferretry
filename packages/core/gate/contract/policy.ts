import { type CapabilityAxis, type PolicyRef, policyRef } from '@ferretry/kernel/contract';
import { z } from 'zod';

/**
 * Gate's policy vocabulary (§7.1). The kernel carries `PolicyRef`s and never interprets them; this file is where the
 * core names live. A plugin adds its own entries (a capability per tool, a remedy per warden action, an audit kind)
 * through its own contract with `policyRef`, reviewed with that plugin. Copied from today's
 * `protocol/src/lib/grants.ts` and `step-up.ts`, field for field, with the names turned into refs.
 */

// ─── capabilities ─────────────────────────────────────────────────────────────────────────────────────────────────

/** The capabilities the operator is asked about (today's `DAEMON_CAPABILITIES`, unchanged and in order). */
export const CAPABILITY_NAMES = [
  'fleet',
  'terminal',
  'browser',
  'filesystem',
  'warden',
  'pairing',
  'secrets',
  'sharing',
  'voice',
  'device',
] as const;
export type CapabilityName = (typeof CAPABILITY_NAMES)[number];

/** A capability ref whose literal name is kept, so a lookup in a grant set is typed. */
export type CapabilityRef<N extends CapabilityName = CapabilityName> = PolicyRef<'capability'> & N;

const capability = <const N extends CapabilityName>(name: N): CapabilityRef<N> =>
  policyRef('capability', name) as CapabilityRef<N>;

/** The core capability refs a descriptor's `capability.capability` names. */
export const CAPABILITIES = {
  fleet: capability('fleet'),
  terminal: capability('terminal'),
  browser: capability('browser'),
  filesystem: capability('filesystem'),
  warden: capability('warden'),
  pairing: capability('pairing'),
  secrets: capability('secrets'),
  sharing: capability('sharing'),
  voice: capability('voice'),
  device: capability('device'),
} as const satisfies { readonly [K in CapabilityName]: CapabilityRef<K> };

export const CapabilityNameSchema = z.enum(CAPABILITY_NAMES);

/** The core capability a ref names, or `undefined` for one Gate does not know (fail closed: `undetermined`). */
export function coreCapabilityName(ref: PolicyRef<'capability'>): CapabilityName | undefined {
  return (CAPABILITY_NAMES as readonly string[]).includes(ref) ? (ref as string as CapabilityName) : undefined;
}

export const CAPABILITY_AXES = ['use', 'configure'] as const satisfies readonly CapabilityAxis[];
export const CapabilityAxisSchema = z.enum(CAPABILITY_AXES);

/** One capability's two axes (today's `CapabilityGrant`). */
export const CapabilityGrantSchema = z.strictObject({ use: z.boolean(), configure: z.boolean() });
export type CapabilityGrant = z.infer<typeof CapabilityGrantSchema>;

/** A full grant set: every capability named, nothing else (today's `CapabilityGrantsSchema`). */
export const CapabilityGrantsSchema = z.strictObject(
  Object.fromEntries(CAPABILITY_NAMES.map(name => [name, CapabilityGrantSchema])) as {
    readonly [K in CapabilityName]: typeof CapabilityGrantSchema;
  },
);
export type CapabilityGrants = z.infer<typeof CapabilityGrantsSchema>;

const grantsWhere = (grant: (name: CapabilityName) => CapabilityGrant): CapabilityGrants =>
  Object.freeze(Object.fromEntries(CAPABILITY_NAMES.map(name => [name, grant(name)])) as CapabilityGrants);

/** Today's daemon-wide default: everything granted; the owner narrows (docs/grants.md, permissive by default). */
export const DEFAULT_CAPABILITY_GRANTS: CapabilityGrants = grantsWhere(() => ({ use: true, configure: true }));
/** A worker machine: nothing at all. It dials in to be driven and holds no authority over this daemon (docs/pairing.md). */
export const NO_DEVICE_GRANTS: CapabilityGrants = grantsWhere(() => ({ use: false, configure: false }));
/** A limited device: the fleet to use, nothing else (today's `LIMITED_DEVICE_GRANTS`). */
export const LIMITED_DEVICE_GRANTS: CapabilityGrants = grantsWhere(name => ({
  use: name === 'fleet',
  configure: false,
}));
/** A device with everything (today's `FULL_DEVICE_GRANTS`). */
export const FULL_DEVICE_GRANTS: CapabilityGrants = grantsWhere(() => ({ use: true, configure: true }));

/** Why a governed call was refused, as one closed set (today's `GRANT_REFUSALS`). */
export const GRANT_REFUSALS = [
  'granted',
  'not-granted',
  'device-not-granted',
  'step-up-required',
  'undetermined',
] as const;
export type GrantRefusal = (typeof GRANT_REFUSALS)[number];
export const GrantRefusalSchema = z.enum(GRANT_REFUSALS);

/** `grant_not_granted`, `grant_device_not_granted`, … (today's `grantRefusalCode`). */
export function grantRefusalCode(refusal: GrantRefusal): string {
  return `grant_${refusal.replaceAll('-', '_')}`;
}

/** Today's `capabilityNoun`: what the owner reads in a refusal sentence. */
export const CAPABILITY_NOUNS: Readonly<Record<CapabilityName, string>> = {
  fleet: 'the agent fleet',
  terminal: 'session terminals',
  browser: 'the browser',
  filesystem: 'the project filesystem',
  warden: 'fleet supervision',
  pairing: 'device pairing',
  secrets: 'the secret store',
  sharing: 'registry sharing',
  voice: 'speech and voice',
  device: 'phone screens on workers',
};

/** The `use` capabilities that ask a step-up when governed (today's `STEP_UP_USE_CAPABILITIES`). */
export const STEP_UP_USE_CAPABILITIES: readonly CapabilityName[] = [
  'terminal',
  'browser',
  'pairing',
  'secrets',
  'sharing',
  'device',
];

// ─── remedies and audit kinds ─────────────────────────────────────────────────────────────────────────────────────

/**
 * A warden remedy (today's `WardenRemedyName`). No core route declares one today; the Warden plugin's contract mints
 * its own with `remedyRef`. Absent on a route means no warden may act there.
 */
export const remedyRef = (name: string): PolicyRef<'remedy'> => policyRef('remedy', name);

/** The audit kinds today's audit log records (today's `AUDIT_EVENTS`, in order). */
export const AUDIT_KIND_NAMES = [
  'device.paired',
  'device.revoked',
  'device.expired',
  'host.paired',
  'host.linked',
  'host.revoked',
  'worker.registered',
  'worker.revoked',
  'pairing.code-minted',
  'pairing.refused',
  'session.opened',
  'step-up.succeeded',
  'step-up.failed',
  'step-up.minute', // a yes WITHOUT a passkey, inside the minute of one (point 170)
  'step-up.skipped', // a TEST build asked no passkey for this act (docs/grants.md, "Test builds")
  'passkey.registered',
  'terminal.opened',
  'terminal.closed',
  'terminal.input',
  'fleet.configured',
  'grants.changed',
  'secrets.used',
  'secrets.revealed',
  'accounts.exported',
  'secrets.changed',
  'registry.public.changed',
  'registry.guest.opened',
  'registry.changed',
  'registry.exported',
  'registry.share.minted',
  'registry.share.ended',
  'registry.member.joined',
  'registry.member.passkey-added',
  'registry.member.unlocked',
  'registry.member.join-refused',
  'registry.member.join-proved',
  'registry.member.join-proof-refused',
  'registry.member.new-passkey-used',
  'registry.share.new-passkey-marked',
  'registry.share.new-passkey-cleared',
  'registry.member.revoked',
  'registry.member.key-removed',
  'registry.member.registry-removed',
  'registry.member.renamed',
  'registry.share.cross-member',
  'registry.link.minted',
  'registry.link.copied',
  'registry.link.ended',
  'registry.link.moved',
  'registry.link.changed',
  'registry.link.revived',
  'security.changed',
  'device.key-rotated',
  'pairing.code-revoked',
  'push.changed',
  'warden.configured',
  'warden.ran',
  'browser.opened',
  'browser.proxy-tested',
  'worktree.removed',
  'agent.prompted',
  'agent.tool',
  'surface.control',
  'input.requested',
  'input.delivered',
  'input.refused',
  'input.rebound',
  'input.expired',
  'input.cancelled',
  'input.hold-ended', // today's input.quarantine_ended (§1: hold)
  'input.hold-revealed', // today's input.quarantine_revealed
  'link.opened',
  'ferret.credential-refused',
  'ferret.credential-revoked',
  'phone-approval.raised',
  'phone-approval.refused',
  'phone-approval.settled',
] as const;
export type AuditKindName = (typeof AUDIT_KIND_NAMES)[number];
export type AuditKindRef<N extends string = AuditKindName> = PolicyRef<'audit'> & N;

/** Mints an audit kind ref; a plugin's contract uses it for kinds it adds. */
export const auditKind = <const N extends string>(name: N): AuditKindRef<N> =>
  policyRef('audit', name) as AuditKindRef<N>;

/** Every core audit kind as a ref, keyed by its name: `AUDIT_KINDS['device.paired']`. */
export const AUDIT_KINDS: { readonly [K in AuditKindName]: AuditKindRef<K> } = Object.freeze(
  Object.fromEntries(AUDIT_KIND_NAMES.map(name => [name, auditKind(name)])),
) as { readonly [K in AuditKindName]: AuditKindRef<K> };

/** The kinds kept past rotation (today's `AUDIT_KEPT_EVENTS`). */
export const AUDIT_KEPT_KINDS: readonly (AuditKindName | 'browser.stealth.switched' | 'update.started')[] = [
  'device.paired',
  'device.revoked',
  'device.expired',
  'host.paired',
  'host.revoked',
  'worker.registered',
  'worker.revoked',
  'device.key-rotated',
  'passkey.registered',
  'grants.changed',
  'secrets.changed',
  'registry.public.changed',
  'registry.changed',
  'registry.exported',
  'registry.share.minted',
  'registry.share.ended',
  'registry.member.joined',
  'registry.member.passkey-added',
  'registry.member.join-proved',
  'registry.member.new-passkey-used',
  'registry.share.new-passkey-marked',
  'registry.share.new-passkey-cleared',
  'registry.member.revoked',
  'registry.member.key-removed',
  'registry.member.registry-removed',
  'registry.share.cross-member',
  'registry.link.minted',
  'registry.link.copied',
  'registry.link.ended',
  'registry.link.moved',
  'registry.link.changed',
  'security.changed',
  'warden.configured',
  'browser.stealth.switched', // a plugin's kind (browsers): a security-setting change, kept past rotation
  'update.started', // a plugin's kind (updates): a press on "Update now" was kept as `security.changed` before it had a kind of its own
];

// ─── step-up acts (closed lists) ──────────────────────────────────────────────────────────────────────────────────

export const STEP_UP_ACT_NAMES = [
  'add-device',
  'register-worker',
  'widen-device',
  'enable-agent-control',
  'loosen-config',
  'clone-secrets',
  'loosen-security',
  'registry-install',
  'share-registry',
  'publish-registry',
  'publish-code',
  'share-link',
  'add-2fa-key',
  'allow-profile-targets',
  'approve-sign-in-rule',
  'resume-cut-off',
  'approve-paste-rule',
  'show-terminals',
  'test-browser-proxy',
  'approve-connector',
  'approve-sign-in-grant',
  'approve-plugin',
  'approve-account-default',
  'relocate-ferret',
  'approve-worker-proxy',
  'reveal-value',
  'export-accounts',
  'import-accounts',
  'copy-accounts',
  'delete-older-copies',
] as const;
export type StepUpActName = (typeof STEP_UP_ACT_NAMES)[number];

/** A step-up act ref with its literal kept: `'add-2fa-key'` alone is not one, so a claim cannot be asked by string. */
export type StepUpActRef<N extends StepUpActName = StepUpActName> = PolicyRef<'step-up-act'> & N;

const act = <const N extends StepUpActName>(name: N): StepUpActRef<N> =>
  policyRef('step-up-act', name) as StepUpActRef<N>;

/**
 * The acts that add access or run someone else's code, each wanting a passkey proved for it alone (today's
 * `STEP_UP_ACTS`, same keys, same meanings; see docs/grants.md and docs/design/zero-trust.md).
 */
export const STEP_UP_ACTS = {
  addDevice: act('add-device'),
  registerWorker: act('register-worker'),
  widenDevice: act('widen-device'),
  enableAgentControl: act('enable-agent-control'),
  loosenConfig: act('loosen-config'),
  cloneSecrets: act('clone-secrets'),
  loosenSecurity: act('loosen-security'),
  registryInstall: act('registry-install'),
  shareRegistry: act('share-registry'),
  publishRegistry: act('publish-registry'),
  publishCode: act('publish-code'),
  shareLink: act('share-link'),
  addTwoFactorKey: act('add-2fa-key'),
  allowProfileTargets: act('allow-profile-targets'),
  approveSignInRule: act('approve-sign-in-rule'),
  resumeCutOff: act('resume-cut-off'),
  approvePasteRule: act('approve-paste-rule'),
  showTerminals: act('show-terminals'),
  testBrowserProxy: act('test-browser-proxy'),
  approveConnector: act('approve-connector'),
  approveSignInGrant: act('approve-sign-in-grant'),
  approvePlugin: act('approve-plugin'),
  approveAccountDefault: act('approve-account-default'),
  relocateFerret: act('relocate-ferret'),
  approveWorkerProxy: act('approve-worker-proxy'),
  revealValue: act('reveal-value'),
  exportAccounts: act('export-accounts'),
  importAccounts: act('import-accounts'),
  copyAccounts: act('copy-accounts'),
  deleteOlderCopies: act('delete-older-copies'),
} as const;
export type StepUpAct = (typeof STEP_UP_ACTS)[keyof typeof STEP_UP_ACTS];

export const StepUpActSchema = z.enum(STEP_UP_ACT_NAMES).transform(name => policyRef('step-up-act', name) as StepUpAct);

/**
 * THE ACTS ASKED OF EVERY CALLER, the machine itself included (today's `STEP_UP_ACTS_EVERY_CALLER`): no governed or
 * local check skips them, and each proof is bound to one staged subject.
 */
export const STEP_UP_ACTS_EVERY_CALLER = [
  STEP_UP_ACTS.revealValue,
  STEP_UP_ACTS.exportAccounts,
  STEP_UP_ACTS.addTwoFactorKey,
  STEP_UP_ACTS.approveSignInRule,
  STEP_UP_ACTS.approvePasteRule,
  STEP_UP_ACTS.allowProfileTargets,
  STEP_UP_ACTS.approvePlugin,
  STEP_UP_ACTS.approveAccountDefault,
  STEP_UP_ACTS.publishCode,
  STEP_UP_ACTS.approveWorkerProxy,
  STEP_UP_ACTS.importAccounts,
  STEP_UP_ACTS.copyAccounts,
] as const;
export type EveryCallerStepUpAct = (typeof STEP_UP_ACTS_EVERY_CALLER)[number];
/** An act the machine itself (its admin token, local) is never asked to prove. */
export type MachineSkippableStepUpAct = Exclude<StepUpAct, EveryCallerStepUpAct>;

/**
 * THE ACTS THAT RETURN A PLAINTEXT VALUE to the person (the owner's reveal and export), or seal one for a machine the
 * caller names (a copy of accounts: whoever holds the offer's key reads the values). No build skips their passkey, and
 * none is covered by a generic step-up or an unlock: each takes only a proof bound to its exact act and staged subject
 * (owner rule 2026-12-17: "Passkey is ALWAYS required").
 */
export const STEP_UP_ACTS_RETURN_VALUE = [
  STEP_UP_ACTS.revealValue,
  STEP_UP_ACTS.exportAccounts,
  STEP_UP_ACTS.copyAccounts,
] as const;
export const stepUpReturnsValue = (a: StepUpAct): boolean =>
  (STEP_UP_ACTS_RETURN_VALUE as readonly StepUpAct[]).includes(a);

/**
 * THE ACTS THAT ASK A PASSKEY WHATEVER THE MINUTE SAYS (owner order 2026-12-28, point 170; Kirin's rule of 2026-12-17 stands for the ones
 * that return a value): a new device or more for a device (and a new worker machine), the loosening of the security settings (a
 * longer minute, the unlock off), a plaintext value shown, exported or copied, secrets cloned to another machine, and a standing
 * sign-in rule (it keeps the assertion itself as evidence, which a minute cannot make). Every other act rides on the minute.
 * Adding or removing a passkey is not a step-up act: its own routes ask their own proof and never read the minute.
 */
export const STEP_UP_ACTS_ALWAYS_ASK = [
  STEP_UP_ACTS.addDevice,
  STEP_UP_ACTS.registerWorker,
  STEP_UP_ACTS.widenDevice,
  STEP_UP_ACTS.loosenSecurity,
  STEP_UP_ACTS.revealValue,
  STEP_UP_ACTS.exportAccounts,
  STEP_UP_ACTS.copyAccounts,
  STEP_UP_ACTS.cloneSecrets,
  STEP_UP_ACTS.approveSignInRule,
] as const;
/** Whether the passkey of the last minute may stand in for the proof of this act. */
export const stepUpRidesMinute = (a: StepUpAct): boolean =>
  !(STEP_UP_ACTS_ALWAYS_ASK as readonly StepUpAct[]).includes(a);

/** THE ACTS WHOSE PROOF IS KEPT (today's `STEP_UP_ACTS_STORED_PROOF`): only a standing sign-in rule. */
export const STEP_UP_ACTS_STORED_PROOF = [STEP_UP_ACTS.approveSignInRule] as const;
export type StoredProofStepUpAct = (typeof STEP_UP_ACTS_STORED_PROOF)[number];

export const stepUpSkippableAtMachine = (a: StepUpAct): a is MachineSkippableStepUpAct =>
  !(STEP_UP_ACTS_EVERY_CALLER as readonly StepUpAct[]).includes(a);
export const stepUpKeepsProof = (a: StepUpAct): a is StoredProofStepUpAct =>
  (STEP_UP_ACTS_STORED_PROOF as readonly StepUpAct[]).includes(a);

const stage = <const P extends string>(prefix: P, words: string) =>
  z.custom<`${P}_${string}`>(
    value => typeof value === 'string' && new RegExp(`^${prefix}_[0-9a-f]{24}$`, 'u').test(value),
    `a staged ${words} is ${prefix}_ and 24 hex digits`,
  );

/**
 * A subject DERIVED from what it approves, not a random id this daemon made: the whole SHA-256, never shortened. Somebody else picks part
 * of what is hashed (an offer's key, a list of accounts), so with a short digest they could search for a small request and a large one
 * that share a subject, show the first and spend its proof on the second.
 */
const derived = <const P extends string>(prefix: P, words: string) =>
  z.custom<`${P}_${string}`>(
    value => typeof value === 'string' && new RegExp(`^${prefix}_[0-9a-f]{64}$`, 'u').test(value),
    `${words} is ${prefix}_ and 64 hex digits`,
  );

/** The staged subjects every-caller acts are bound to (today's stage id schemas, same prefixes). */
export const OwnerValueSubjectSchema = stage('rv', 'owner reveal');
export const OwnerExportSubjectSchema = z.custom<`ax_${string}`>(
  value => typeof value === 'string' && /^ax_[0-9a-f]{64}_[0-9a-f]{24}$/u.test(value),
  'an export subject is a selection digest and one-use nonce',
);
export const TwoFactorStageIdSchema = stage('st', '2FA key');
/** A held Registry review; its id covers one publication or export and its exact reviewed digest. */
export const CodePublicationPreviewIdSchema = stage('pcp', 'code publication preview');
export const SignInRuleStageIdSchema = stage('srs', 'standing rule');
export const PasteRuleStageIdSchema = stage('prs', 'paste rule');
/**
 * What an `approve-account-default` proof is bound to: `ad_` and the whole SHA-256 of the one default being put
 * in effect (its scope, place, key and account). Nothing is staged: the daemon derives it from the request and names it in
 * the 403, so a proof for one default sets that default only.
 */
export const AccountDefaultSubjectSchema = derived('ad', 'an account default');
/**
 * What an `import-accounts` proof is bound to: `imp_` and the whole SHA-256 of the staged import's id and the
 * exact selection (which rows, which seeds, how many). Nothing is staged with Access: the daemon derives it from the
 * import it holds and names it in the 403, so a proof for one selection saves that selection only.
 */
export const ImportAccountsSubjectSchema = derived('imp', 'an account import');
/**
 * What a `copy-accounts` proof is bound to: `cpa_` and the WHOLE SHA-256 (64 hex digits) of one exact copy of accounts to another machine
 * (the import id, the target daemon id, the offer's public key, the secret names, the account ids and whether seeds go). Nothing is
 * staged: the source daemon derives it from the VERIFIED offer and the exact request it then seals, and names it in the 403, so a proof
 * for one list, one machine or "no seeds" pays for that copy only.
 */
export const CopyAccountsSubjectSchema = derived('cpa', 'an accounts copy');
/**
 * What an `approve-plugin` proof is bound to: the plugin's id and the SHA-256 of the folder the owner read, `<id>@<hash>`.
 * Nothing is staged: the hash IS the thing approved, so a proof for one version approves that version of that plugin only.
 */
export const PluginApprovalSubjectSchema = z.custom<`${string}@${string}`>(
  value =>
    typeof value === 'string' && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*@[0-9a-f]{64}$/u.test(value) && value.length <= 105,
  'a plugin approval is <plugin id>@<64 hex digits of its hash>',
);

/** Today's `STEP_UP_SUBJECTS`: one kind of stage per every-caller act. */
export const STEP_UP_SUBJECTS = {
  'reveal-value': OwnerValueSubjectSchema,
  'export-accounts': OwnerExportSubjectSchema,
  'add-2fa-key': TwoFactorStageIdSchema,
  'approve-sign-in-rule': SignInRuleStageIdSchema,
  'approve-paste-rule': PasteRuleStageIdSchema,
  'allow-profile-targets': PasteRuleStageIdSchema,
  'approve-plugin': PluginApprovalSubjectSchema,
  'approve-account-default': AccountDefaultSubjectSchema,
  'publish-code': CodePublicationPreviewIdSchema,
  'approve-worker-proxy': z
    .string()
    .min(1)
    .max(256)
    .regex(/^wp_[a-f0-9]{64}:/u),
  'import-accounts': ImportAccountsSubjectSchema,
  'copy-accounts': CopyAccountsSubjectSchema,
} as const;
type SubjectSchemas = typeof STEP_UP_SUBJECTS;
/** The stage id an every-caller act's proof is bound to. */
export type StepUpSubjectOf<A extends EveryCallerStepUpAct> =
  A extends StepUpActRef<infer N> ? (N extends keyof SubjectSchemas ? z.infer<SubjectSchemas[N]> : never) : never;

/** The error code a governed route answers when it needs a step-up this caller does not hold. */
export const STEP_UP_REQUIRED_CODE = 'grant_step_up_required' as const;
/** The error code when the unlock is on and this holder has not unlocked. */
export const UNLOCK_REQUIRED_CODE = 'unlock_required' as const;
/** A worker machine called a route that is not a worker route (`403 worker_not_admitted`). */
export const WORKER_NOT_ADMITTED_CODE = 'worker_not_admitted' as const;
/** Anyone but a worker machine called a worker route (`403 worker_only`). */
export const WORKER_ONLY_CODE = 'worker_only' as const;
/** A device held to tags on a route, or with a query word, that is not on its list. */
export const DEVICE_HELD_CODE = 'device_held' as const;
/** A person route refused to a ferret (`403 owner_only`). */
export const OWNER_ONLY_CODE = 'owner_only' as const;
/** Today's `ownerOnlyWords`. */
export const ownerOnlyWords = (doing: string): string => `only a person ${doing}; a ferret asks the owner instead`;

/** Why a ceremony was refused (today's `STEP_UP_REFUSALS`). */
export const STEP_UP_REFUSALS = [
  'not-a-device',
  'origin-not-allowed',
  'registration-closed',
  'too-many-passkeys',
  'no-passkey',
  'not-verified',
  'rotation-required',
  'not-at-machine',
  'unknown-device',
  'no-minute', // the minute's yes was asked and no passkey of this device stood within it: an ordinary state, the passkey is asked next
] as const;
export type StepUpRefusal = (typeof STEP_UP_REFUSALS)[number];
export const stepUpRefusalCode = (refusal: StepUpRefusal): string => `step_up_${refusal.replaceAll('-', '_')}`;

/** The demand that needed the step-up: a closed pair plus the one act (today's `StepUpDemandSchema`). */
export const StepUpDemandSchema = z.strictObject({
  capability: CapabilityNameSchema,
  axis: CapabilityAxisSchema,
  act: z.enum(STEP_UP_ACT_NAMES).optional(),
  subject: z.string().min(1).max(256).optional(),
  /** Daemon-generated words for the exact selection bound to this demand; never imported values. */
  summary: z.string().min(1).max(256).optional(),
});
export type StepUpDemand = z.infer<typeof StepUpDemandSchema>;

/** The `403 grant_step_up_required` body (today's `StepUpRequiredBodySchema`). */
export const StepUpRequiredBodySchema = z.strictObject({
  error: z.string().min(1),
  code: z.literal(STEP_UP_REQUIRED_CODE),
  demand: StepUpDemandSchema,
});
export type StepUpRequiredBody = z.infer<typeof StepUpRequiredBodySchema>;

// ─── descriptor helpers ───────────────────────────────────────────────────────────────────────────────────────────

/** `cap('fleet', 'configure')`: a descriptor's capability demand on a core capability. */
export function cap(
  capability: CapabilityName,
  axis: CapabilityAxis,
  options: {
    readonly narrowing?: true;
    readonly promptsAsUse?: true;
    readonly grantOnly?: true;
    readonly limitedWords?: string;
    readonly boundProof?: true;
    readonly act?: StepUpActRef;
  } = {},
): {
  readonly capability: PolicyRef<'capability'>;
  readonly axis: CapabilityAxis;
  readonly narrowing?: true;
  readonly promptsAsUse?: true;
  readonly grantOnly?: true;
  readonly limitedWords?: string;
  readonly boundProof?: true;
  readonly act?: StepUpActRef;
} {
  return Object.freeze({ capability: CAPABILITIES[capability], axis, ...options });
}

/** `audit('fleet.configured')`: a descriptor's audit declaration recording one kind. */
export function audit<const N extends string>(kind: N): { readonly record: AuditKindRef<N> } {
  return Object.freeze({ record: auditKind(kind) });
}
