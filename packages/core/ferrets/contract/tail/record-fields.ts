import { z } from 'zod';

/**
 * THE ROW'S CONTRACT: what a conversation row says besides its words, so a chat can be drawn from the log alone. One owner,
 * one set of shapes: the type a translator writes, the record the log hands out, the wire and the row all take these fields as
 * they are spelled here. Every word in a field goes through the masks like text; no field ever carries bytes or a path.
 *
 *   - `by`: who said a `note` (a sentence that is neither the person's, the agent's nor an error): the person's local slash command
 *     or its output, the harness, or Ferretry itself.
 *   - `source`: where the row's own line sits in the transcript it was read from: the byte `offset` (where the line STARTS) and `length` (its bytes) of THE LINE in its
 *     file, and the file's `identity` (16 lowercase hex characters) when the opened file can be proved; no `identity` is no proof.
 *     Search, the fork menu and a picture's handle (`offset.length.ordinal`) all name a line by this place. Only a transcript row
 *     has one, and never a path.
 *   - `clipped`: the row's text was shortened; this is how long the whole of it was.
 *   - `images`: the media types of the line's pictures, in order (the position is the handle's ordinal). A message with only a
 *     picture is a row with no text.
 *   - `failed`: a `tool-result` that says the tool failed.
 *   - `app`: a `tool-result` that IS an MCP App's entry: what a chat needs to draw its frame and ask for the page by its hash. Only
 *     the producer that identified the entry sets it; what a tool's text merely claims is never trusted.
 */

/** Who said a `note`. */
export const NOTE_BYS = ['command', 'harness', 'ferretry'] as const;
export type NoteBy = (typeof NOTE_BYS)[number];

/** A transcript file's identity: sixteen lowercase hex characters. */
export const RECORD_IDENTITY = /^[0-9a-f]{16}$/u;
/** The most pictures one line can name (a handle's ordinal is at most 255). */
export const MAX_RECORD_IMAGES = 256;

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

/** Where a row's line is in the transcript it was read from. A type from the schema (not an interface), so it is plain JSON on the bus. */
export const RecordSourceSchema = z.strictObject({
  via: z.literal('transcript'),
  /** The file's identity: 16 lowercase hex characters; absent = no proof. */
  identity: z.string().regex(RECORD_IDENTITY).optional(),
  /** Where the line STARTS in its file, in bytes from the file's first byte. */
  offset: count,
  /** The line's own bytes (its newline not counted). */
  length: count,
});
export type RecordSource = z.infer<typeof RecordSourceSchema>;

/** The most bytes (as JSON) an app's `csp` may take: the lists can name 128 domains of 300 characters, which no row has room for. */
export const MAX_APP_CSP_BYTES = 4 * 1024;

const AppShape = z.strictObject({
  server: z.string().min(1).max(200),
  tool: z.string().min(1).max(200),
  resourceUri: z.string().min(1).max(2000).startsWith('ui://'),
  sha256: z.string().regex(/^[0-9a-f]{64}$/u),
  serverDigest: z.string().min(8).max(128).optional(),
  bytes: count,
  csp: z
    .strictObject({
      connectDomains: z.array(z.string().min(1).max(300)).max(64).optional(),
      resourceDomains: z.array(z.string().min(1).max(300)).max(64).optional(),
    })
    .optional(),
  prefersBorder: z.boolean().optional(),
});

/**
 * The reference an MCP App's entry carries (the same shape the ACP runner records; the chat asks for the page by `sha256`). A `csp`
 * over {@link MAX_APP_CSP_BYTES} is left OFF, never cut: an app with no csp is one the chat refuses to draw, which is the safe side.
 */
export const RecordAppSchema = AppShape.transform((app): z.output<typeof AppShape> => {
  if (app.csp === undefined || new TextEncoder().encode(JSON.stringify(app.csp)).length <= MAX_APP_CSP_BYTES)
    return app;
  const { csp: _cut, ...rest } = app;
  return rest;
});
export type RecordApp = z.infer<typeof RecordAppSchema>;

/** One picture's media type, as a chat paints it (`image/png`); anything else is not named. */
export const RecordImageSchema = z
  .string()
  .max(40)
  .regex(/^image\/[a-z0-9][a-z0-9.+-]*$/u);

/** The send proof a stored row carries: the key of the send it proves and how it was seen. Set by the runtime alone, for the daemon's own readers; no chat and no device ever gets it. */
export const MAX_SENT_KEY = 256;
export const RecordSentSchema = z.strictObject({
  key: z.string().min(1).max(MAX_SENT_KEY),
  via: z.enum(['transcript', 'protocol-echo']),
});
export type RecordSent = z.infer<typeof RecordSentSchema>;

/** The fields every record shape (unified, stored, wire, row) carries beside its id, kind, words, tool and time. */
export interface RecordFields {
  readonly by?: NoteBy;
  readonly source?: RecordSource;
  readonly clipped?: number;
  readonly images?: readonly string[];
  readonly failed?: true;
  readonly app?: RecordApp;
  /** The send this row proves (set by the runtime from the same batch's proofs; never from a translator). */
  readonly sent?: RecordSent;
}

/** The fields as one shape: what a stored body, a wire record and a translator's record are each checked against. */
export const RecordFieldsSchema = z.object({
  by: z.enum(NOTE_BYS).optional(),
  source: RecordSourceSchema.optional(),
  clipped: count.optional(),
  images: z.array(RecordImageSchema).max(MAX_RECORD_IMAGES).optional(),
  failed: z.literal(true).optional(),
  app: RecordAppSchema.optional(),
  sent: RecordSentSchema.optional(),
});

/**
 * The fields of a record, each read on its own: a field that does not fit is left out, never the whole row (a row with a bad
 * field is still a row). `undefined` fields are not carried.
 */
export function recordFieldsOf(value: unknown): RecordFields {
  const held = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  const fields: { -readonly [K in keyof RecordFields]: RecordFields[K] } = {};
  const by = RecordFieldsSchema.shape.by.safeParse(held.by);
  if (by.success && by.data !== undefined) fields.by = by.data;
  const source = RecordFieldsSchema.shape.source.safeParse(held.source);
  if (source.success && source.data !== undefined) fields.source = source.data;
  const clipped = RecordFieldsSchema.shape.clipped.safeParse(held.clipped);
  if (clipped.success && clipped.data !== undefined) fields.clipped = clipped.data;
  const images = RecordFieldsSchema.shape.images.safeParse(held.images);
  if (images.success && images.data !== undefined) fields.images = images.data;
  const failed = RecordFieldsSchema.shape.failed.safeParse(held.failed);
  if (failed.success && failed.data !== undefined) fields.failed = failed.data;
  const app = RecordFieldsSchema.shape.app.safeParse(held.app);
  if (app.success && app.data !== undefined) fields.app = app.data;
  const sent = RecordFieldsSchema.shape.sent.safeParse(held.sent);
  if (sent.success && sent.data !== undefined) fields.sent = sent.data;
  return fields;
}

/**
 * The id a harness gives the entry for an MCP App (`<s|t><n>:app[+<k>]`, made by the harness's own `identify`, never by an agent or
 * a tool). A tool result of any other harness, whatever its content says, never names an app.
 */
export const APP_ENTRY_ID = /^[st]\d+:app(\+\d+)?$/u;

/**
 * Whether a harness key is one of Ferretry's own (`ferretry-free`, `ferretry-strict`). Only their records can name an app or
 * carry the call id an app pairs with: another harness's record never reaches an app, whatever it says.
 */
export const isFerretryHarness = (harness: string): boolean =>
  harness === 'ferretry-free' || harness === 'ferretry-strict';

/**
 * THE ONE RULE for whether a tool result IS an MCP App's entry (the old reader's marker and the Tail's `app` field both take it
 * from here): a Ferretry harness's own, with an app entry's id, whose content is an object. Returns that object's `app` and `call`
 * as they stand, for the caller's strict schema to accept or refuse; `undefined` for anything else. What a tool's text merely claims
 * is never trusted: only a result whose harness and id say so is looked into at all.
 */
export function appEntryOf(
  harness: string,
  entryId: string | undefined,
  content: unknown,
): { readonly app: unknown; readonly call: unknown } | undefined {
  if (!isFerretryHarness(harness) || !APP_ENTRY_ID.test(entryId ?? '')) return undefined;
  if (typeof content !== 'object' || content === null || Array.isArray(content)) return undefined;
  const { app, call } = content as Record<string, unknown>;
  return { app, call };
}
