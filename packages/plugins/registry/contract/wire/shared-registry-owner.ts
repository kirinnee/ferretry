/**
 * The owner's side of registries: the wire for making a registry on this machine, adding skills and MCP
 * setups to it, publishing new versions, withdrawing, and exporting a signed file
 * (docs/registry.md § The publisher side). The frozen item and the signed file themselves are
 * `./shared-registry.ts`; this file is only what the owner's routes say to each other.
 *
 * Every route is `sharing` (use), and a ferret may only LIST. A write by a ferret is refused by the
 * daemon, because export signs as this machine.
 *
 * ## One digest binds a preview to a publish
 *
 * A preview answers a `digest`: the SHA-256 of the canonical JSON of the frozen item exactly as the
 * preview showed it, with its identity (item id, version) normalised so the same content hashes the
 * same whichever item it becomes. Adding or publishing sends that digest back, and the daemon re-reads
 * the source and refuses unless it hashes the same — so what the person read is what gets frozen. It
 * is NOT the digest in the signed manifest, which covers the identity as well.
 */
import { z } from 'zod';
import { CAPABILITIES, STEP_UP_ACTS, STEP_UP_REQUIRED_CODE } from '@ferretry/core-gate/contract';
import { RegistryPackageSchema } from '../items/package.ts';
import { InstantSchema } from './foreign.ts';
import { DaemonIdSchema } from './foreign.ts';
import {
  RegistryDescriptionSchema,
  RegistryDigestSchema,
  RegistryHarnessSchema,
  RegistryItemKindSchema,
  RegistryItemNameSchema,
  RegistryLabelSchema,
  RegistrySummarySchema,
  RegistryVisibilitySchema,
  SharedRegistryIdSchema,
  SharedRegistryItemIdSchema,
} from './shared-registry.ts';
import { RegistryChangesSchema } from './shared-registry-diff.ts';
import { RegistryLinkIdSchema } from './shared-registry-link.ts';
import { RegistryInstallWarningSchema, RegistryReviewEntrySchema } from './shared-registry-review.ts';

/** Most registries one machine keeps. Making one past it is refused `registries_full`. */
export const SHARED_REGISTRIES_PATH = '/v1/registries';

/** `GET /v1/registry-items`: the shared items this machine keeps, whichever registries list them. */
export const REGISTRY_ITEMS_PATH = '/v1/registry-items';

/** Registry's code-signing refusal; the held review id is added as its demand's subject. */
export const CODE_PUBLICATION_REFUSAL = {
  status: 403,
  body: {
    error: 'Publishing or exporting a plugin needs a fresh passkey confirmation for these reviewed bytes.',
    code: STEP_UP_REQUIRED_CODE,
    demand: { capability: CAPABILITIES.sharing, axis: 'use', act: STEP_UP_ACTS.publishCode },
  },
} as const;

export const REGISTRIES_MAX_PER_PUBLISHER = 256;

/** Most shared items one machine keeps. A new item past it is refused `items_full`. */
export const SHARED_ITEMS_MAX = 4_096;

/** The sentence a request for a public registry is refused with. */
export const REGISTRY_PUBLIC_UNAVAILABLE =
  'A public registry is not available yet. Registries are shared with the people you add as members, and until members exist, as a file.';

/** Where the source of a skill is: the SKILL.md path the skills inventory lists, or the skill's name. */
const RegistrySourceSkillSchema = z.strictObject({
  kind: z.literal('skill'),
  skill: z.string().min(1).max(4_096),
});

/** Where the source of an MCP setup is: an MCP inventory server id, or the server's name. */
const RegistrySourceMcpSchema = z.strictObject({
  kind: z.literal('mcp'),
  mcp: z.string().min(1).max(256),
});

/** A portable package prepared on the CLI machine; it contains bytes, never a path for the daemon to open. */
const RegistrySourceToolSchema = z.strictObject({
  kind: z.literal('tool'),
  name: RegistryItemNameSchema,
  package: RegistryPackageSchema,
});
const RegistrySourcePluginSchema = z.strictObject({ kind: z.literal('plugin'), plugin: RegistryItemNameSchema });

/** What a person points at to add to a registry. */
export const RegistryItemSourceSchema = z.discriminatedUnion('kind', [
  RegistrySourceSkillSchema,
  RegistrySourceMcpSchema,
  RegistrySourceToolSchema,
  RegistrySourcePluginSchema,
]);
export type RegistryItemSource = z.infer<typeof RegistryItemSourceSchema>;

/** A resolved path, inventory id, or the digest of an existing frozen tool blob. Package bytes never enter a listing. */
export const RegistrySourceReferenceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('skill'), path: z.string().min(1).max(4_096) }),
  z.strictObject({ kind: z.literal('mcp'), id: z.string().min(1).max(128), name: z.string().min(1).max(256) }),
  z.strictObject({ kind: z.literal('tool'), name: RegistryItemNameSchema, digest: RegistryDigestSchema }),
  z.strictObject({ kind: z.literal('plugin'), name: RegistryItemNameSchema }),
]);
export type RegistrySourceReference = z.infer<typeof RegistrySourceReferenceSchema>;

/** A file or field left out of the frozen copy, and why. Nothing is skipped without one. */
export const RegistrySourceProblemSchema = z.strictObject({
  /** The path inside the skill, or the field of the setup. */
  subject: z.string().min(1).max(512),
  reason: z.string().min(1).max(1_024),
});
export type RegistrySourceProblem = z.infer<typeof RegistrySourceProblemSchema>;

// ── The registry and what it holds ────────────────────────────────────────────────────────────────

/** One published version of an item. Its bytes never change. */
const RegistryItemVersionSchema = z.strictObject({
  version: z.number().int().min(1),
  /** The digest the signed manifest lists for it. */
  digest: RegistryDigestSchema,
  size: z.number().int().min(1),
  publishedAt: InstantSchema,
  /** When the version was retired (versions, 3d); unset while it is in use. */
  retiredAt: InstantSchema.optional(),
});
/**
 * Whether the source has changed since the latest version was frozen.
 * `withdrawn` items are not looked at. `unavailable`: the skill or the server is not there any more.
 */
const RegistrySourceStateSchema = z.enum(['unchanged', 'changed', 'unavailable', 'withdrawn']);
export type RegistrySourceState = z.infer<typeof RegistrySourceStateSchema>;

const OwnedRegistryItemSchema = z.strictObject({
  itemId: SharedRegistryItemIdSchema,
  kind: RegistryItemKindSchema,
  name: RegistryItemNameSchema,
  /** The current version's summary. */
  summary: RegistrySummarySchema,
  harness: RegistryHarnessSchema.optional(),
  source: RegistrySourceReferenceSchema,
  /** The version every registry that lists this item live puts in its manifest. Absent from an older daemon: the latest. */
  current: z.number().int().min(1).optional(),
  /** Only when it was asked for (`?sourceState=1`): finding it re-reads the source, so a plain list does not. */
  sourceState: RegistrySourceStateSchema.optional(),
  /** Why a source is `unavailable`, in words. */
  sourceNote: z.string().max(1_024).optional(),
  /** Set when the item was withdrawn. */
  withdrawnAt: InstantSchema.optional(),
  /** Oldest first. */
  versions: z.array(RegistryItemVersionSchema).min(1).readonly(),
});
export type OwnedRegistryItem = z.infer<typeof OwnedRegistryItemSchema>;

/** A registry is the default (where one tap adds) or one of the others. Kept by id, never by name. */
const RegistryRoleSchema = z.enum(['default', 'collection']);
export const OwnedRegistrySchema = z.strictObject({
  id: SharedRegistryIdSchema,
  name: RegistryLabelSchema,
  description: RegistryDescriptionSchema,
  /** What the signed manifest calls this machine: set when the registry is made, changed with a new revision. */
  publisherName: RegistryLabelSchema,
  visibility: RegistryVisibilitySchema,
  /** Goes up by one on every change to what a manifest says, and never otherwise. */
  revision: z.number().int().min(1),
  /** When the current revision was made. An export signs this instant, so exporting twice is the same bytes. */
  issuedAt: InstantSchema,
  createdAt: InstantSchema,
  /** Absent from an older daemon: every registry was then a collection. */
  role: RegistryRoleSchema.optional(),
  items: z.array(OwnedRegistryItemSchema).readonly(),
});
export type OwnedRegistry = z.infer<typeof OwnedRegistrySchema>;

/** `GET /v1/registries`: every registry on this machine. */
export const OwnedRegistryListSchema = z.strictObject({
  publisher: DaemonIdSchema,
  /** The registry one tap adds to. Absent when there is none yet, and from an older daemon. */
  defaultRegistryId: SharedRegistryIdSchema.optional(),
  registries: z.array(OwnedRegistrySchema).readonly(),
});
export type OwnedRegistryList = z.infer<typeof OwnedRegistryListSchema>;

// ── The shared items ─────────────────────────────────────────────────────────────────────────────

/** One version of a shared item, and where it is in use. */
export const OwnedSharedItemVersionSchema = z.strictObject({
  version: z.number().int().min(1),
  /** Bytes of the frozen copy, which is the same whichever registry lists it. */
  size: z.number().int().min(1),
  publishedAt: InstantSchema,
  /** When the version was retired (versions, 3d); unset while it is in use. */
  retiredAt: InstantSchema.optional(),
  summary: RegistrySummarySchema,
  /** Skills only: how many files it holds. */
  fileCount: z.number().int().min(0).optional(),
  /** Every registry lists the current version, so this is the live registries for it and empty for any other. */
  usedBy: z.strictObject({
    registryIds: z.array(SharedRegistryIdSchema).readonly(),
    /** Links serving this version that are pending, live or ending (registries 3f-5); absent from a daemon that has no links. */
    linkIds: z.array(RegistryLinkIdSchema).readonly().optional(),
  }),
});
export type OwnedSharedItemVersion = z.infer<typeof OwnedSharedItemVersionSchema>;
/** Whether a registry lists the item now, or did once and took it out. */
const OwnedSharedItemRegistrySchema = z.strictObject({
  registryId: SharedRegistryIdSchema,
  state: z.enum(['live', 'withdrawn']),
  withdrawnAt: InstantSchema.optional(),
});
/** An item of the table: kept once, listed by any number of registries. */
export const OwnedSharedItemSchema = z.strictObject({
  itemId: SharedRegistryItemIdSchema,
  kind: RegistryItemKindSchema,
  name: RegistryItemNameSchema,
  /** The current version's summary. */
  summary: RegistrySummarySchema,
  harness: RegistryHarnessSchema.optional(),
  /** Where the current version was read from. */
  source: RegistrySourceReferenceSchema,
  /** The version every registry that lists this item live puts in its manifest. */
  current: z.number().int().min(1),
  createdAt: InstantSchema,
  /** Only when it was asked for (`?sourceState=1`), and against the current version. */
  sourceState: RegistrySourceStateSchema.optional(),
  sourceNote: z.string().max(1_024).optional(),
  registries: z.array(OwnedSharedItemRegistrySchema).readonly(),
  /** Oldest first. */
  versions: z.array(OwnedSharedItemVersionSchema).min(1).readonly(),
});
export type OwnedSharedItem = z.infer<typeof OwnedSharedItemSchema>;

/** `GET /v1/registry-items`. */
export const OwnedSharedItemListSchema = z.strictObject({
  publisher: DaemonIdSchema,
  defaultRegistryId: SharedRegistryIdSchema.optional(),
  items: z.array(OwnedSharedItemSchema).readonly(),
});
export type OwnedSharedItemList = z.infer<typeof OwnedSharedItemListSchema>;

// ── Registries ─────────────────────────────────────────────────────────────────────────────────────

/** `POST /v1/registries`. `visibility` is `members`; `public` is refused with {@link REGISTRY_PUBLIC_UNAVAILABLE}. */
export const CreateRegistryRequestSchema = z.strictObject({
  name: RegistryLabelSchema,
  description: RegistryDescriptionSchema.optional(),
  visibility: RegistryVisibilitySchema.optional(),
});
export type CreateRegistryRequest = z.infer<typeof CreateRegistryRequestSchema>;

/**
 * `PATCH /v1/registries/:id`: rename it, describe it, change the name this machine signs it under, or make it the
 * default. `role` can only be `default`: the default moves by promoting another registry, so there is never
 * none by accident. Making a registry the default changes nothing a manifest says, so the revision stays.
 */
export const UpdateRegistryRequestSchema = z
  .strictObject({
    name: RegistryLabelSchema.optional(),
    description: RegistryDescriptionSchema.optional(),
    publisherName: RegistryLabelSchema.optional(),
    visibility: RegistryVisibilitySchema.optional(),
    role: z.literal('default').optional(),
  })
  .refine(
    request =>
      request.name !== undefined ||
      request.description !== undefined ||
      request.publisherName !== undefined ||
      request.visibility !== undefined ||
      request.role !== undefined,
    'name a change: a name, a description, a publisher name, a visibility or a role',
  );
export type UpdateRegistryRequest = z.infer<typeof UpdateRegistryRequestSchema>;

/** `DELETE /v1/registries/:id`. */
export const DeletedRegistrySchema = z.strictObject({ registryId: SharedRegistryIdSchema });
export type DeletedRegistry = z.infer<typeof DeletedRegistrySchema>;

// ── Items ────────────────────────────────────────────────────────────────────────────────────────

/**
 * `POST /v1/registries/:id/items/preview`: a new item from a source, or — with `itemId` — the NEXT version of
 * an item already in the registry, read from the source it remembers. `summary` is the person's own words
 * for a new item; it is part of what the digest binds.
 */
export const RegistryItemPreviewRequestSchema = z.union([
  z.strictObject({ source: RegistryItemSourceSchema, summary: RegistrySummarySchema.optional() }),
  z.strictObject({ itemId: SharedRegistryItemIdSchema }),
]);
export type RegistryItemPreviewRequest = z.infer<typeof RegistryItemPreviewRequestSchema>;

/** Exactly what an installer would see of the frozen candidate, and the digest that binds it. */
export const RegistryItemPreviewSchema = z.strictObject({
  registryId: SharedRegistryIdSchema,
  /** A same-name tool source publishes a new version, or says explicitly that nothing changed. */
  updateNotice: z.string().min(1).max(1_024).optional(),
  /** The tool source is the current frozen version, so confirming it writes nothing. */
  sameAsCurrent: z.literal(true).optional(),
  /** Set when this would be a new version of an existing item. */
  itemId: SharedRegistryItemIdSchema.optional(),
  kind: RegistryItemKindSchema,
  name: RegistryItemNameSchema,
  summary: RegistrySummarySchema,
  harness: RegistryHarnessSchema.optional(),
  /** WHERE the source is, as resolved: the SKILL.md path, or the file or fleet record the MCP server comes from. */
  location: z.string().min(1).max(2_048),
  /** The version this would be: 1 for a new item. */
  version: z.number().int().min(1),
  /** The version it would follow, when the frozen copy is the same as that one (nothing to publish). */
  sameAsVersion: z.number().int().min(1).optional(),
  /**
   * The newest SHELVED version the frozen copy is the same as, when no version it could be published against is.
   * Publishing is still allowed — it makes a new number — so this is a warning for the person, not a refusal.
   */
  sameAsRetiredVersion: z.number().int().min(1).optional(),
  digest: RegistryDigestSchema,
  /** Bytes of the frozen item. */
  size: z.number().int().min(1),
  review: z.array(RegistryReviewEntrySchema).readonly(),
  warnings: z.array(RegistryInstallWarningSchema).readonly(),
  problems: z.array(RegistrySourceProblemSchema).readonly(),
  /** Against the CURRENT version, when this would be a new version of an item that exists: what a person reads differently. */
  changes: RegistryChangesSchema.optional(),
});
export type RegistryItemPreview = z.infer<typeof RegistryItemPreviewSchema>;

/**
 * `POST /v1/registries/:id/items`: a new item, only if the source still hashes to `digest`; or an item this machine
 * already keeps, listed here too. `version` is the one the person reviewed and must still be the current one.
 */
export const AddRegistryItemRequestSchema = z.union([
  z.strictObject({
    source: RegistryItemSourceSchema,
    digest: RegistryDigestSchema,
    summary: RegistrySummarySchema.optional(),
  }),
  z.strictObject({ itemId: SharedRegistryItemIdSchema, version: z.number().int().min(1) }),
]);
export type AddRegistryItemRequest = z.infer<typeof AddRegistryItemRequestSchema>;

/** `POST /v1/registries/:id/items/:itemId/versions`: the next version, only if the source still hashes to `digest`. */
export const PublishRegistryVersionRequestSchema = z.strictObject({ digest: RegistryDigestSchema });
export type PublishRegistryVersionRequest = z.infer<typeof PublishRegistryVersionRequestSchema>;

/** The answer to adding an item or publishing a version. */
export const PublishedRegistryItemSchema = z.strictObject({
  registryId: SharedRegistryIdSchema,
  itemId: SharedRegistryItemIdSchema,
  itemVersion: z.number().int().min(1),
  /** The digest the signed manifest lists for this version. */
  digest: RegistryDigestSchema,
  revision: z.number().int().min(1),
  item: OwnedRegistryItemSchema,
});
export type PublishedRegistryItem = z.infer<typeof PublishedRegistryItemSchema>;

/** `DELETE /v1/registries/:id/items/:itemId`. */
export const WithdrawnRegistryItemSchema = z.strictObject({
  registryId: SharedRegistryIdSchema,
  itemId: SharedRegistryItemIdSchema,
  revision: z.number().int().min(1),
  withdrawnAt: InstantSchema,
});
export type WithdrawnRegistryItem = z.infer<typeof WithdrawnRegistryItemSchema>;

// ── Export ───────────────────────────────────────────────────────────────────────────────────────

/**
 * `POST /v1/registries/:id/export`: the registry as a signed file. The answer is a `SharedRegistryFile`.
 * Without `itemIds`, every listed item travels, at its latest version.
 */
export const ExportRegistryRequestSchema = z.strictObject({
  /** Bind the signing act to the registry revision the person reviewed. */
  revision: z.number().int().min(1).optional(),
  itemIds: z.array(SharedRegistryItemIdSchema).min(1).max(200).optional(),
});
export type ExportRegistryRequest = z.infer<typeof ExportRegistryRequestSchema>;

// ── One-tap Add, and Undo ────────────────────────────────────────────────────────────────────────

/** How long the daemon keeps the Undo of a one-tap Add, in seconds. The app's own toast is shorter. */
export const QUICK_ADD_UNDO_SECONDS = 60;

/** `POST /v1/registry-items/quick-add`. */
export const QUICK_ADD_PATH = `${REGISTRY_ITEMS_PATH}/quick-add`;

/** `POST /v1/registry-items/quick-add/undo`. */
export const QUICK_ADD_UNDO_PATH = `${QUICK_ADD_PATH}/undo`;

/**
 * What the frozen candidate of a one-tap Add shows, before it is listed anywhere: the preview of an item with no
 * registry of its own yet. `digest` is the content digest, the same value the registry's own preview answers.
 */
export const SharedItemPreviewSchema = RegistryItemPreviewSchema.omit({ registryId: true });
export type SharedItemPreview = z.infer<typeof SharedItemPreviewSchema>;

/**
 * `POST /v1/registry-items/quick-add`: a source this machine has not shared yet, or an item it already keeps. There is
 * NO field for "this is clean": the daemon reads the source once, decides for itself and answers `review` when
 * anything wants a person's eyes.
 */
export const QuickAddRequestSchema = z.union([
  z.strictObject({ source: RegistryItemSourceSchema }),
  z.strictObject({ itemId: SharedRegistryItemIdSchema }),
]);
export type QuickAddRequest = z.infer<typeof QuickAddRequestSchema>;

/** The token of an Undo: 128 random bits, valid for {@link QUICK_ADD_UNDO_SECONDS} and good once. */
const QuickAddUndoTokenSchema = z.string().regex(/^cqu_[A-Za-z0-9_-]{22}$/u);
/**
 * What a one-tap Add did. `added` (201) wrote the default registry; `already` (200) found it listed there; `review`
 * (200) wrote NOTHING: a warning, a file left out, a missing summary, or an existing version with warnings means a
 * person reads it first, and `preview` is what they read (absent only when the one reason is `needs-summary`).
 */
export const QuickAddAnswerSchema = z.discriminatedUnion('outcome', [
  z.strictObject({
    outcome: z.literal('added'),
    registry: z.strictObject({
      registryId: SharedRegistryIdSchema,
      name: RegistryLabelSchema,
      revision: z.number().int().min(1),
      /** True when this tap made the default registry. */
      created: z.boolean(),
    }),
    itemId: SharedRegistryItemIdSchema,
    itemVersion: z.number().int().min(1),
    /** The digest the default registry's signed manifest lists. */
    digest: RegistryDigestSchema,
    newItem: z.boolean(),
    /** The source has changed since the version added was frozen; nothing new was published. */
    sourceChanged: z.boolean(),
    undo: z.strictObject({ token: QuickAddUndoTokenSchema, expiresAt: InstantSchema }),
  }),
  z.strictObject({
    outcome: z.literal('already'),
    registryId: SharedRegistryIdSchema,
    itemId: SharedRegistryItemIdSchema,
    itemVersion: z.number().int().min(1),
  }),
  z.strictObject({
    outcome: z.literal('review'),
    reasons: z
      .array(z.enum(['warnings', 'problems', 'needs-summary']))
      .min(1)
      .readonly(),
    preview: SharedItemPreviewSchema.optional(),
  }),
]);
export type QuickAddAnswer = z.infer<typeof QuickAddAnswerSchema>;

/** `POST /v1/registry-items/quick-add/undo`. */
export const QuickAddUndoRequestSchema = z.strictObject({ token: QuickAddUndoTokenSchema });
/**
 * What Undo did: `retracted` took the item out as if it had never been listed (nobody had been shown that revision);
 * `withdrawn` is the ordinary withdrawal, kept as a record, because a member may already have read it.
 */
export const QuickAddUndoneSchema = z.strictObject({
  registryId: SharedRegistryIdSchema,
  itemId: SharedRegistryItemIdSchema,
  mode: z.enum(['retracted', 'withdrawn']),
  revision: z.number().int().min(1),
  /** The item itself was dropped from the store too: this tap had made it and no registry lists it any more. */
  itemRemoved: z.boolean(),
});
export type QuickAddUndone = z.infer<typeof QuickAddUndoneSchema>;

// ── Versions of one item ─────────────────────────────────────────────────────────────────────────

/**
 * `GET /v1/registry-items/:itemId/versions/:version`: one frozen version, read in full — what an installer of
 * exactly that version would be shown. Read from the stored copy, never the source.
 */
const SharedItemVersionDetailSchema = z.strictObject({
  itemId: SharedRegistryItemIdSchema,
  version: z.number().int().min(1),
  kind: RegistryItemKindSchema,
  name: RegistryItemNameSchema,
  summary: RegistrySummarySchema,
  harness: RegistryHarnessSchema.optional(),
  size: z.number().int().min(1),
  publishedAt: InstantSchema,
  retiredAt: InstantSchema.optional(),
  review: z.array(RegistryReviewEntrySchema).readonly(),
  warnings: z.array(RegistryInstallWarningSchema).readonly(),
});
export type SharedItemVersionDetail = z.infer<typeof SharedItemVersionDetailSchema>;

/** `POST /v1/registry-items/:itemId/versions/preview`: nothing to say; the item remembers where its source is. */
export const PreviewSharedItemVersionRequestSchema = z.strictObject({});
/** `POST /v1/registry-items/:itemId/versions`: the next version, only if the source still hashes to `digest`. */
export const PublishSharedItemVersionRequestSchema = z.strictObject({ digest: RegistryDigestSchema });
/** Where a published version went: one entry per registry that lists the item live, each bumped by one revision. */
const PublishedSharedItemRegistrySchema = z.strictObject({
  registryId: SharedRegistryIdSchema,
  revision: z.number().int().min(1),
  /** The digest that registry's signed manifest lists for this version. */
  digest: RegistryDigestSchema,
});
/** The answer to publishing a version at the item. */
export const PublishedSharedItemSchema = z.strictObject({
  itemId: SharedRegistryItemIdSchema,
  itemVersion: z.number().int().min(1),
  /** The version every live registry serves now. */
  current: z.number().int().min(1),
  registries: z.array(PublishedSharedItemRegistrySchema).readonly(),
  item: OwnedSharedItemSchema,
});
export type PublishedSharedItem = z.infer<typeof PublishedSharedItemSchema>;

/** `PUT /v1/registry-items/:itemId/current`: make a kept version the one every live registry serves, only if `from` is still current. */
export const MakeCurrentRequestSchema = z.strictObject({
  version: z.number().int().min(1),
  from: z.number().int().min(1),
});
/** `PATCH /v1/registry-items/:itemId/versions/:version`: retire a version (it stops being offered) or bring it back. */
export const RetireVersionRequestSchema = z.strictObject({ retired: z.boolean() });
/** The answer to retiring or unretiring: the version's new state and every live registry the change raised. */
export const RetiredVersionSchema = z.strictObject({
  itemId: SharedRegistryItemIdSchema,
  version: z.number().int().min(1),
  /** When it was retired; unset when it is in use again. */
  retiredAt: InstantSchema.optional(),
  /** False when the version was already in the state asked for: nothing was written and no revision rose. */
  changed: z.boolean(),
  registries: z
    .array(z.strictObject({ registryId: SharedRegistryIdSchema, revision: z.number().int().min(1) }))
    .readonly(),
});
export type RetiredVersion = z.infer<typeof RetiredVersionSchema>;
