import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';

/**
 * THE WIRE (docs/code-plugins.md). One list for in-tree and added plugins, and the views `fy plugin` and the app read.
 * Every field a person reads is a name, a version, a hash or a sentence: never a file's text except the review's diff,
 * and never a secret.
 */

export const PLUGIN_ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
export const PluginHostIdSchema = z.string().regex(PLUGIN_ID_PATTERN).max(40);

/** What a listed plugin is doing: serving, waiting for the owner's first yes, parked after crashing, or not running. */
export const PLUGIN_STATES = ['running', 'pending-approval', 'parked', 'stopped'] as const;
export const PluginStateSchema = z.enum(PLUGIN_STATES);
export type PluginState = z.infer<typeof PluginStateSchema>;

export const PLUGIN_ORIGINS = ['in-tree', 'added'] as const;
export const PluginOriginSchema = z.enum(PLUGIN_ORIGINS);

/** SHA-256, lower-case hex. */
export const ClientHashSchema = z.string().regex(/^[0-9a-f]{64}$/u);

/** The client half of one plugin: its hash and where this daemon serves exactly that version. */
export const ClientHalfSchema = z.strictObject({
  hash: ClientHashSchema,
  url: z.string().regex(/^\/v1\/plugins\/[a-z][a-z0-9-]*\/client\/[0-9a-f]{64}\.js$/u),
});
export type ClientHalf = z.infer<typeof ClientHalfSchema>;

/** A route or socket key as a manifest declares it (`GET /v1/board/:boardId`). */
export const RouteKeySchema = z
  .string()
  .max(300)
  .regex(/^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) \/\S*$/u);

/**
 * THE CLIENT-CAPABILITY DESCRIPTOR: what one built-in package declares, at the version THIS daemon runs, for a client half
 * to reach. An app built before that version has no manifest for it; this is inside the signed list, so the app can open
 * the declared bridges to the fetched half and nothing else.
 *
 * Each package lists only its OWN keys. A half's authority is its own package's keys plus those of every id in
 * `consumes`, each read from that id's entry in the same list; an id the list does not describe means no bridge at all.
 * It grants nothing on the daemon, which still checks the device's grants on every call. An added plugin never carries one.
 *
 * THIS DAEMON DOES NOT SEND IT in the list any more (no app code reads it, and it was most of the list's bytes). The field
 * stays optional so a list from an older daemon is still read, and so the piece that needs it can ask for it separately.
 */
export const ClientBridgesSchema = z.strictObject({
  /** The packages whose contracts this package consumes, by id. */
  consumes: z.array(PluginHostIdSchema).max(200),
  routes: z.array(RouteKeySchema).max(1000),
  sockets: z.array(RouteKeySchema).max(100),
  /** Names of the events it publishes or subscribes to. */
  events: z.array(z.string().min(1).max(128)).max(200),
});

export const PluginListEntrySchema = z.strictObject({
  id: PluginHostIdSchema,
  version: z.string().min(1).max(64),
  origin: PluginOriginSchema,
  core: z.boolean(),
  /** In the fixed set that simple mode keeps on. Always `false` until the chat-set wave sets it. */
  chatSet: z.boolean(),
  state: PluginStateSchema,
  reason: z.string().min(1).max(500).optional(),
  client: ClientHalfSchema.optional(),
  /** Sent only by an older daemon (built-in packages); this daemon's list leaves it out. Absent for an added plugin. */
  bridges: ClientBridgesSchema.optional(),
});
export type PluginListEntry = z.infer<typeof PluginListEntrySchema>;

/** What the daemon signs: the canonical (RFC 8785) JSON of exactly this, under the `plugin-list` kind of the catalog signer. */
export const SignedPluginListDocumentSchema = z.strictObject({
  daemonId: z.string().min(1).max(200),
  signedAt: InstantSchema,
  entries: z.array(PluginListEntrySchema).max(1000),
});
export type SignedPluginListDocument = z.infer<typeof SignedPluginListDocumentSchema>;

/**
 * `GET /v1/plugins/list`: the document, the daemon's identity key (SPKI, base64url: its hash is `daemonId`) and the
 * signature (base64url) over `registrySignedBytes('plugin-list', SHA-256(canonical(document)))`.
 */
export const PluginListSchema = SignedPluginListDocumentSchema.extend({
  publicKey: z.string().min(1).max(200),
  signature: z.string().min(1).max(200),
});
export type PluginList = z.infer<typeof PluginListSchema>;

/** The hook points a plugin declares, one short sentence each, as the review and `fy plugin inspect` list them. */
export const HookPointSchema = z.string().min(1).max(300);

/** An update waiting for the owner's yes. */
export const PendingUpdateSchema = z.strictObject({
  hash: ClientHashSchema,
  version: z.string().min(1).max(64).optional(),
  whatChanged: z.string().min(1).max(2000).optional(),
  /** The ferret that last wrote the folder, when the daemon could tell. */
  changedBy: z.string().min(1).max(200).optional(),
  /** The agenda ask the owner answers it on (`A12`). */
  ask: z.string().min(1).max(40).optional(),
  at: InstantSchema,
  /** Why the folder cannot be reviewed as a plugin yet (a manifest the daemon refused), instead of a diff. */
  refusal: z.string().min(1).max(1000).optional(),
});
export type PendingUpdate = z.infer<typeof PendingUpdateSchema>;

/** One folder under `$FY_HOME/plugins/`, as `fy plugin ls` and `fy plugin inspect` read it. */
export const AddedPluginViewSchema = z.strictObject({
  id: PluginHostIdSchema,
  title: z.string().min(1).max(200).optional(),
  author: z.string().min(1).max(200).optional(),
  describe: z.string().min(1).max(500).optional(),
  /** Which halves the folder has. */
  shapes: z.array(z.enum(['daemon', 'client'])).max(2),
  state: PluginStateSchema,
  reason: z.string().min(1).max(500).optional(),
  /** The version the owner approved, and the one running now (they differ while a new one starts). */
  approved: z
    .strictObject({ version: z.string().min(1).max(64), hash: ClientHashSchema, at: InstantSchema })
    .optional(),
  pending: PendingUpdateSchema.optional(),
  /** The last start error, shown on the row while the old version keeps running. */
  error: z.string().min(1).max(1000).optional(),
  osLimits: z.boolean(),
  /** The plugin's daemon half may load or run code at run time that nobody reviewed: shown in red wherever the plugin is shown. */
  loadsCodeAtRunTime: z.boolean(),
  programs: z.array(z.string().min(1).max(200)).max(50),
  hookPoints: z.array(HookPointSchema).max(500),
  crashes: z.number().int().nonnegative(),
});
export type AddedPluginView = z.infer<typeof AddedPluginViewSchema>;

export const AddedPluginListSchema = z.strictObject({ plugins: z.array(AddedPluginViewSchema).max(1000) });

/** `GET /v1/plugins/added/:id/review`: everything the owner reads before the yes. */
export const PluginReviewSchema = z.strictObject({
  id: PluginHostIdSchema,
  hash: ClientHashSchema,
  version: z.string().min(1).max(64).optional(),
  author: z.string().min(1).max(200).optional(),
  changedBy: z.string().min(1).max(200).optional(),
  whatChanged: z.string().min(1).max(2000).optional(),
  hookPoints: z.array(HookPointSchema).max(500),
  programs: z.array(z.string().min(1).max(200)).max(50),
  osLimits: z.boolean(),
  /** The plugin declares that it may load or run code at run time that nobody reviewed: the owner is told in red before the yes. */
  loadsCodeAtRunTime: z.boolean(),
  /** Each changed file with its line counts: the overview that opens into the diff. */
  stat: z
    .array(
      z.strictObject({
        path: z.string().max(500),
        added: z.number().int().nonnegative(),
        removed: z.number().int().nonnegative(),
        binary: z.boolean(),
      }),
    )
    .max(500),
  /** The full diff against the approved version; for a first version, every file in full. */
  diff: z.string().max(2_000_000),
  /** What is worth a look (patterns, never a gate: the built files are the boundary); at most 20 sentences. */
  advice: z.array(z.string().min(1).max(500)).max(20).default([]),
  refusal: z.string().min(1).max(1000).optional(),
});
export type PluginReview = z.infer<typeof PluginReviewSchema>;

/** `POST /v1/plugins/added/:id/approve` and `/reject`: the hash the owner read. A newer save makes it refuse. */
export const DecisionRequestSchema = z.strictObject({ hash: ClientHashSchema });

/** `POST /v1/plugins/added`: a new starter folder. */
export const PLUGIN_SHAPES = ['daemon', 'client', 'both'] as const;
export const NewPluginRequestSchema = z.strictObject({
  id: PluginHostIdSchema,
  shape: z.enum(PLUGIN_SHAPES).default('both'),
});
export type NewPluginRequest = z.input<typeof NewPluginRequestSchema>;
export const NewPluginAnswerSchema = z.strictObject({
  id: PluginHostIdSchema,
  folder: z.string().min(1).max(500),
  files: z.array(z.string()).max(50),
});

export const PluginLogsSchema = z.strictObject({
  id: PluginHostIdSchema,
  lines: z.array(z.string().max(2000)).max(1000),
});

export const PLUGIN_ERROR_CODES = {
  notFound: 'plugin_not_found',
  idTaken: 'plugin_id_taken',
  badId: 'plugin_bad_id',
  stale: 'plugin_changed_since_read',
  nothingPending: 'plugin_nothing_pending',
  notRunning: 'plugin_not_running',
  clientNotFound: 'plugin_client_not_found',
} as const;
