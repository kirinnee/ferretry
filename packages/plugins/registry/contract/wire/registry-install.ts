/**
 * Installing a registry item on the subscriber's OWN daemon (docs/registry.md § Installing). The
 * installer is daemon B: paired to the subscriber's browser in the ordinary way, and never a member of
 * the publisher. B never talks to the publisher, and it does not take the caller's word for what the
 * publisher said — it checks the publisher's signature and the item's digest itself, so an item from a
 * file someone sent is exactly as trustworthy as one fetched live.
 *
 * TWO STEPS, EACH SCOPE ITS OWN ROUTES. A route declares exactly one capability, and a project write is
 * governed by `filesystem` while a runtime write is governed by `fleet`, so each scope has its own
 * preview and apply (docs/grants.md, as session MCP does):
 *
 * 1. `POST …/<scope>/preview` verifies everything and answers the review — every file in full, every
 *    command line, every secret the item asks for, every warning — and a `previewId`. It writes nothing.
 * 2. `POST …/<scope>` applies exactly that preview, with the installer's explicit choice of which of
 *    THEIR OWN secrets fills each placeholder. The preview is bound to the item's digest and the target.
 *
 * NOTHING AUTO-UPDATES. An install is pinned to the publisher's fingerprint, the item version and its
 * digest. A later version is a new preview and a new yes.
 */
import { z } from 'zod';
import { InstantSchema } from './foreign.ts';
import { InstallHarnessSchema } from './install-harness.ts';
import { DaemonIdSchema } from './foreign.ts';
import { SecretNameSchema } from '@ferretry/core-vault/contract';
import {
  REGISTRY_MCP_MAX_ENV,
  RegistryLabelSchema,
  SharedRegistryItemSchema,
  SignedRegistryItemVersionsSchema,
  SignedRegistryManifestSchema,
} from './shared-registry.ts';
import { RegistryChangesSchema } from './shared-registry-diff.ts';
import { RegistryInstallWarningSchema, RegistryReviewEntrySchema } from './shared-registry-review.ts';
import { RegistryInstallPreviewIdSchema, RegistryInstallIdSchema } from '../wire.ts';
import { RegistryProvenanceSchema } from './registry-provenance.ts';
export {
  RegistryProvenanceSchema,
  type RegistryProvenance,
  type RegistrySignedProvenance,
  type RegistryPublicProvenance,
  type RegistryLinkProvenance,
} from './registry-provenance.ts';
export { RegistryInstallPreviewIdSchema, RegistryInstallIdSchema, type RegistryInstallId } from '../wire.ts';

export const REGISTRY_INSTALLS_PATH = '/v1/registry-installs' as const;

/** `PATCH <REGISTRY_INSTALLS_PATH>/<scope>/<installId>`: stay on a version or skip one (docs/registry.md § Stay or skip). */
export const registryInstallPath = (scope: RegistryInstallScope, installId: string): string =>
  `${REGISTRY_INSTALLS_PATH}/${scope}/${installId}`;

/** The two scopes' own routes: `<REGISTRY_INSTALLS_PATH>/project` and `…/runtime`, each with a `/preview`. */
export const registryInstallsPath = (scope: RegistryInstallScope, preview = false): string =>
  `${REGISTRY_INSTALLS_PATH}/${scope}${preview ? '/preview' : ''}`;

/**
 * The most a preview request may weigh, refused before it is parsed. An item is at most 2 MiB of text
 * and JSON may spell one control character as six, so 12 MiB of item plus the manifest's 200 lines
 * (well under 1 MiB) fits with room; 16 MiB is that, rounded up.
 */
export const REGISTRY_INSTALL_PREVIEW_MAX_BODY_BYTES = 16 * 1024 * 1024;

/** How long a preview may be applied. Long enough to read every file; short enough to be the same decision. */
export const REGISTRY_INSTALL_PREVIEW_TTL_SECONDS = 600;

/** Placeholder → the installer's own secret, or `null` for unbound. At most one per variable an item can set. */
export const RegistrySecretBindingsSchema = z
  .record(SecretNameSchema, SecretNameSchema.nullable())
  .refine(bindings => Object.keys(bindings).length <= REGISTRY_MCP_MAX_ENV, `at most ${REGISTRY_MCP_MAX_ENV} secrets`);
export type RegistrySecretBindings = z.infer<typeof RegistrySecretBindingsSchema>;

export type RegistryInstallPreviewId = z.infer<typeof RegistryInstallPreviewIdSchema>;

export const RegistryInstallScopeSchema = z.enum(['project', 'runtime', 'machine']);
export type RegistryInstallScope = z.infer<typeof RegistryInstallScopeSchema>;

/**
 * Where an item lands. A project is one B already knows (a registered project or managed worktree), and
 * the harness says which folder a skill goes in (`.claude/skills` or `.agents/skills`). A runtime is an
 * existing runtime and one of its profiles. B refuses a target it does not know rather than making one.
 */
export const RegistryInstallTargetSchema = z.discriminatedUnion('scope', [
  z.strictObject({ scope: z.literal('machine') }),
  z.strictObject({
    scope: z.literal('project'),
    /** Absolute; B resolves it against the projects it knows. */
    projectRoot: z.string().min(1).max(4_096).startsWith('/'),
    harness: InstallHarnessSchema,
  }),
  z.strictObject({
    scope: z.literal('runtime'),
    runtime: z.string().min(1).max(128),
    profile: z.string().min(1).max(128),
  }),
]);
export type RegistryInstallTarget = z.infer<typeof RegistryInstallTargetSchema>;

/** `POST /v1/registry-installs/<scope>/preview`: the signed manifest and one item, as fetched or as read from a file. */
export const RegistryInstallPreviewRequestSchema = z.strictObject({
  signedManifest: SignedRegistryManifestSchema,
  item: SharedRegistryItemSchema,
  target: RegistryInstallTargetSchema,
  /** The person chose a version lower than the one installed; the review then says so first. */
  allowOlder: z.literal(true).optional(),
  /**
   * The publisher's signed list of the versions it offers for this item. REQUIRED when `item` is not the version the
   * manifest lists (moving to an older or other offered version), and checked against the manifest. Left out otherwise.
   */
  signedVersions: SignedRegistryItemVersionsSchema.optional(),
  /**
   * The person saw that files of this install were edited here and chose to replace them. The preview then lists
   * `edited` and keeps the hashes it saw, so a file edited again before the apply is refused.
   */
  replaceEdited: z.literal(true).optional(),
});
export type RegistryInstallPreviewRequest = z.infer<typeof RegistryInstallPreviewRequestSchema>;

/**
 * One secret the item asks for, and whether B holds a secret of that same name (it is never bound for you).
 * `held` is OPTIONAL BECAUSE IT IS A DISCLOSURE: it tells the caller which secret NAMES exist on this
 * machine, which only a caller who may list secrets (`secrets.use`, as `GET /v1/secrets` asks) is told.
 * For any other caller it is left out, and the review still lists every placeholder.
 */
export const RegistryInstallSecretSchema = z.strictObject({
  placeholder: SecretNameSchema,
  held: z.boolean().optional(),
});
export type RegistryInstallSecret = z.infer<typeof RegistryInstallSecretSchema>;

/** What was changed on this machine since the install wrote it, as a Replace would overwrite it. */
export const RegistryInstallEditedSchema = z.strictObject({
  /** Files of a skill folder, relative to it. */
  paths: z.array(z.string().min(1).max(4_096)).max(256),
  /** The runtime's stored component was edited. */
  component: z.boolean().optional(),
  /** The `.mcp.json` entry (the server's name) was edited. */
  entry: z.string().min(1).max(64).optional(),
});
export type RegistryInstallEdited = z.infer<typeof RegistryInstallEditedSchema>;

/** The review: what B verified, and everything the item brings. */
export const RegistryMcpUseSchema = z.strictObject({
  everywhere: z.boolean(),
  profiles: z.array(z.string().min(1).max(128)).max(1000),
});
export type RegistryMcpUse = z.infer<typeof RegistryMcpUseSchema>;
export const RegistryInstallPreviewSchema = z.strictObject({
  previewId: RegistryInstallPreviewIdSchema,
  expiresAt: InstantSchema,
  provenance: RegistryProvenanceSchema,
  /** `firstSeen`: B had no install from this publisher, so its fingerprint is pinned by this one. */
  publisher: z.strictObject({ daemonId: DaemonIdSchema, name: RegistryLabelSchema, firstSeen: z.boolean() }).optional(),
  target: RegistryInstallTargetSchema,
  /** Where it would write, in words: a folder, `.mcp.json`, or a runtime and profile. */
  destination: z.string().min(1),
  review: z.array(RegistryReviewEntrySchema),
  secrets: z.array(RegistryInstallSecretSchema).max(REGISTRY_MCP_MAX_ENV),
  warnings: z.array(RegistryInstallWarningSchema),
  /** The install this would replace at the same target, when there is one. */
  replaces: z
    .strictObject({
      installId: RegistryInstallIdSchema,
      version: z.union([z.number().int().min(1), z.string().min(1).max(256)]),
    })
    .optional(),
  /** When it replaces: what changed, from the copy on THIS machine (as installed, local edits included) to this item. */
  changes: RegistryChangesSchema.optional(),
  /** A public/download MCP replacement keeps these existing choices; a changed choice invalidates Confirm. */
  mcpUse: RegistryMcpUseSchema.optional(),
  /** `replaceEdited` was asked for: what this machine's edits are that the install will overwrite. */
  edited: RegistryInstallEditedSchema.optional(),
  /** When the offered version was published, when its source says so (RG-15). Left out when nothing tells. */
  publishedAt: InstantSchema.optional(),
  /**
   * A PUBLIC item published under 3 days ago waits until this time (RG-15). Installing before it needs
   * `installBeforeWait` on the apply, and the same confirm as any install.
   */
  waitsUntil: InstantSchema.optional(),
});
export type RegistryInstallPreview = z.infer<typeof RegistryInstallPreviewSchema>;

/**
 * `POST /v1/registry-installs/<scope>`: apply one preview. `secretBindings` names EVERY placeholder the
 * preview listed, each mapped to one of the installer's own secrets or to `null`. `null` LEAVES THE
 * VARIABLE OUT of what is written: the install lands, the program runs without it, and the apply's notes
 * say so. An unbound placeholder is never filled by a secret of the same name — nobody gets "it used my
 * key" without having chosen it.
 */
export const RegistryInstallRequestSchema = z.strictObject({
  previewId: RegistryInstallPreviewIdSchema,
  secretBindings: RegistrySecretBindingsSchema,
  /** The person chose "Download now" on an item that still waits (RG-15). Without it a waiting item is refused. */
  installBeforeWait: z.literal(true).optional(),
});
export type RegistryInstallRequest = z.infer<typeof RegistryInstallRequestSchema>;

/** One install, as B records and lists it (`GET /v1/registry-installs`). */
export const RegistryInstallSchema = z.strictObject({
  installId: RegistryInstallIdSchema,
  installedAt: InstantSchema,
  provenance: RegistryProvenanceSchema,
  target: RegistryInstallTargetSchema,
  destination: z.string().min(1),
  /** Removed through its owning plugin. Uninstall now forgets this receipt without touching a replacement. */
  removed: z.literal(true).optional(),
  /** Placeholder → the installer's own secret it was bound to, or `null` when left unbound. */
  secretBindings: RegistrySecretBindingsSchema,
  /** The publisher withdrew this item. It keeps working and gets no updates; it cannot be installed again. */
  withdrawn: z.literal(true).optional(),
  /** It carries a code plugin: a withdrawn or blocked one is parked (stopped), not left running. */
  codePlugin: z.literal(true).optional(),
  /** The person chose to stay on this version: the app does not ask about any update. */
  hold: z.literal(true).optional(),
  /** The person skipped this version number: the app does not ask about that one. */
  skippedVersion: z.number().int().min(1).optional(),
});
export type RegistryInstall = z.infer<typeof RegistryInstallSchema>;

/**
 * `PATCH <REGISTRY_INSTALLS_PATH>/<scope>/<installId>`: stay or skip. `hold: false` and `skippedVersion: null` clear
 * what was set. Nothing here is ever automatic and nothing here touches a file.
 */
export const RegistryInstallPrefsRequestSchema = z
  .strictObject({
    hold: z.boolean().optional(),
    skippedVersion: z.number().int().min(1).nullable().optional(),
  })
  .refine(body => body.hold !== undefined || body.skippedVersion !== undefined, 'say hold, skippedVersion, or both');
export type RegistryInstallPrefsRequest = z.infer<typeof RegistryInstallPrefsRequestSchema>;

/** What an apply answers: the install as recorded, and anything the person should know about how it landed. */
export const RegistryInstalledSchema = z.strictObject({
  install: RegistryInstallSchema,
  /** Plain sentences, e.g. that a project server needs a variable set in the ferret's environment. */
  notes: z.array(z.string().min(1)),
});
export type RegistryInstalled = z.infer<typeof RegistryInstalledSchema>;

/** What a remove answers. */
export const RegistryInstallRemovedSchema = z.strictObject({
  installId: RegistryInstallIdSchema,
  provenance: RegistryProvenanceSchema,
  destination: z.string().min(1),
  notes: z.array(z.string().min(1).max(500)).max(16).optional(),
});
export type RegistryInstallRemoved = z.infer<typeof RegistryInstallRemovedSchema>;

export const RegistryInstallListSchema = z.strictObject({
  installs: z.array(RegistryInstallSchema),
  /** Set when the file of hold/skip choices is damaged: the list is complete but shows none of those choices. */
  note: z.string().min(1).max(500).optional(),
});
export type RegistryInstallList = z.infer<typeof RegistryInstallListSchema>;

/**
 * Why B refused, so a client words each one differently. In the order B checks (docs/registry.md):
 *
 * - `registry_signature_invalid`: the manifest was not signed by the machine it names.
 * - `registry_item_mismatch`: the item is not the version, or not the bytes, the signed manifest lists.
 * - `registry_publisher_changed`: B already installed from a publisher of this registry under a different
 *   fingerprint — a different machine is using the same registry.
 * - `registry_revision_older`: the manifest is an older revision of this registry than B has already seen.
 * - `registry_downgrade`: the version is lower than the one installed, and the person did not choose that.
 * - `registry_item_invalid`: the item breaks a bundle rule (path, size, a raw secret).
 * - `registry_not_installable`: an artifact is opened, not installed; or a kind this target cannot take.
 * - `registry_target_unknown`: B does not know that project, runtime or profile.
 * - `registry_preview_unknown`, `registry_preview_expired`: apply again from a fresh preview.
 * - `registry_bindings_invalid`: a placeholder was left out, an extra one named, or an own secret B lacks.
 * - `registry_install_conflict`: something already sits where the item would land, and B did not write it.
 * - `registry_install_edited`: what THIS install wrote there was edited on this machine since. Nothing is
 *   overwritten until the person asks to replace the edits (`replaceEdited`); a file edited again after
 *   that review is refused the same way.
 * - `registry_install_unknown`: B has no install with that id (remove).
 * - `registry_waiting`: a public item published under 3 days ago was applied before its wait ended without
 *   `installBeforeWait`. Nothing was installed; the preview is kept so the same review can be applied with it.
 * - `registry_item_withdrawn`: the publisher withdrew this item, so it cannot be installed again.
 * - `registry_publisher_blocked`: the person blocked this publisher's code plugins on this machine.
 */
export const REGISTRY_INSTALL_REFUSALS = [
  'registry_signature_invalid',
  'registry_item_mismatch',
  'registry_publisher_changed',
  'registry_revision_older',
  'registry_downgrade',
  'registry_item_invalid',
  'registry_not_installable',
  'registry_target_unknown',
  'registry_preview_unknown',
  'registry_preview_expired',
  'registry_bindings_invalid',
  'registry_install_conflict',
  'registry_install_edited',
  'registry_install_unknown',
  'registry_waiting',
  'registry_item_withdrawn',
  'registry_publisher_blocked',
] as const;
export const RegistryInstallRefusalSchema = z.enum(REGISTRY_INSTALL_REFUSALS);
export type RegistryInstallRefusal = z.infer<typeof RegistryInstallRefusalSchema>;

/** `GET <REGISTRY_INSTALLS_PATH>/targets`: where an item can be installed on THIS machine. */
export const REGISTRY_INSTALL_TARGETS_PATH = `${REGISTRY_INSTALLS_PATH}/targets` as const;

/**
 * The runtimes an item can be installed into, with the profile each launches with (an install into a runtime lands in
 * that profile, so a runtime is only a target together with it). Names and ids only: nothing a runtime holds.
 */
export const RegistryInstallTargetsSchema = z.strictObject({
  runtimes: z.array(
    z.strictObject({
      id: z.string().min(1),
      name: z.string().min(1),
      profile: z.string().min(1),
      /** The harness the runtime runs, by its plugin KEY (`claude-code`, `codex`); a key Registries has no layout for is listed and refused at the install. */
      harness: z.string().min(1).max(64),
    }),
  ),
});
export type RegistryInstallTargets = z.infer<typeof RegistryInstallTargetsSchema>;
