/** Reading a ferret's conversation: transcript pages, logs, search inside one, images (today's `session-transcript.ts`). */
import { InstantSchema, JsonValueSchema } from '@ferretry/std';
import { z } from 'zod';
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';

/**
 * One transcript message. `point` and `selectionBinding` are opaque strings the harness's `TranscriptReader` mints
 * (today's `ExactConversationMessagePointSchema`); Conversation only carries them.
 */
export const TranscriptMessageSchema = z.strictObject({
  point: z.string().min(1),
  role: z.enum(['user', 'assistant', 'developer', 'system']),
  text: z.string(),
  timestamp: InstantSchema.optional(),
  selectionBinding: z.string().min(1),
});
export type TranscriptMessage = z.infer<typeof TranscriptMessageSchema>;

export const TranscriptPageSchema = z.strictObject({
  v: z.literal(1),
  ferret: FerretIdSchema,
  messages: z.array(TranscriptMessageSchema).readonly(),
  nextCursor: z.string().min(1).nullable(),
  previousCursor: z.string().min(1).nullable().optional(),
});
export type TranscriptPage = z.infer<typeof TranscriptPageSchema>;

const EventRoleSchema = z.enum(['user', 'assistant', 'developer', 'system', 'tool']);

/**
 * One event of a ferret's transcript tail, in the order the harness wrote it: a message, a tool call the ferret made, or
 * the result that came back. This is the tail a CHECK reads (what a turn did: a PR it opened, a command it ran), where
 * `TranscriptMessageSchema` is the page a person reads (messages only, each bound to a cursor token). Every string in it,
 * a tool call's input and a tool result's content included, has been through the read-scoped redaction.
 */
export const TranscriptEventSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('message'),
    role: EventRoleSchema,
    text: z.string(),
    timestamp: InstantSchema.optional(),
    /** `harness` is text the harness wrote into the user channel itself: never something the owner said. */
    inputSource: z.enum(['native-queue', 'harness']).optional(),
    /** The harness's own id of the assistant message this text is part of, when it names one (a Claude assistant record). */
    messageId: z.string().min(1).optional(),
    /** A Codex record's turn, carried forward from the rollout's `task_started` / `turn_context` record (Codex names none on a message). */
    turnId: z.string().min(1).optional(),
  }),
  z.strictObject({
    kind: z.literal('tool-call'),
    role: EventRoleSchema,
    timestamp: InstantSchema.optional(),
    call: z.strictObject({ id: z.string().min(1), name: z.string().min(1), input: JsonValueSchema }),
    /** The harness's own id of the assistant message that made this call: every block of one message shares it. */
    messageId: z.string().min(1).optional(),
    /** A Codex call's turn, carried forward from the rollout's turn markers (Codex names none on a call). */
    turnId: z.string().min(1).optional(),
    /** A later end or start/context boundary superseded this call: its turn can no longer be proved active. */
    turnEnded: z.literal(true).optional(),
    /** Where in its rollout file a Codex call's record starts (bytes): the proof of which launch's process wrote it. */
    byteOffset: z.number().int().nonnegative().optional(),
  }),
  z.strictObject({
    kind: z.literal('tool-result'),
    role: EventRoleSchema,
    timestamp: InstantSchema.optional(),
    result: z.strictObject({
      callId: z.string().min(1),
      content: JsonValueSchema,
      text: z.string().optional(),
      isError: z.boolean(),
    }),
  }),
]);
export type TranscriptEvent = z.infer<typeof TranscriptEventSchema>;

/** The newest events of a ferret's transcript, oldest first (`ConversationApi.transcriptEvents`). */
export const TranscriptEventTailSchema = z.strictObject({
  v: z.literal(1),
  ferret: FerretIdSchema,
  events: z.array(TranscriptEventSchema).readonly(),
  /** The harness's own id of the conversation the file holds (a Codex rollout's), when the file names one: the file's identity. */
  conversation: z.string().min(1).optional(),
});
export type TranscriptEventTail = z.infer<typeof TranscriptEventTailSchema>;

/**
 * The ONE shell tool call a ferret is waiting on, as its own transcript wrote it (`ConversationApi.pendingToolUse`):
 * its id, its tool and the `command` field of its input, nothing else of the call and none of the conversation around
 * it. The Warden's alone (`conversationFor`): a permission prompt's command is read from here, never from the screen.
 * The command has been through the read-scoped redaction, so no secret value reaches the Warden through it.
 */
export const PendingToolUseSchema = z.strictObject({
  toolUseId: z.string().min(1),
  tool: z.string().min(1),
  input: z.strictObject({ command: z.string() }),
});
export type PendingToolUse = z.infer<typeof PendingToolUseSchema>;

/**
 * The newest events of a ferret's transcript as ONE masked text, every kind rendered as the operator's log reads it —
 * messages, reasoning, tool calls and results, usage, turn markers, compactions, errors, attachments
 * (`ConversationApi.transcriptLog`).
 */
export const TranscriptLogTailSchema = z.strictObject({
  v: z.literal(1),
  ferret: FerretIdSchema,
  log: z.string(),
});
export type TranscriptLogTail = z.infer<typeof TranscriptLogTailSchema>;

export interface TranscriptEventsOptions {
  /** How many of the newest events; the transcript's own bound when absent. */
  readonly limit?: number;
}

/**
 * What the owner said to a ferret: every message of theirs, from the queue, the send ledger and the turn documents
 * (`ConversationApi.ownerWords`). A message with a recorded author is the owner's only when that record says so; one
 * with none is the owner's less any paragraph that is Ferretry's own notice.
 */
export const OwnerWordsSchema = z.strictObject({
  v: z.literal(1),
  ferret: FerretIdSchema,
  words: z.array(z.string()).readonly(),
});
export type OwnerWords = z.infer<typeof OwnerWordsSchema>;

export interface OwnerWordsOptions {
  /**
   * Refuse rather than guess. A best-effort read answers with whatever it could read; a strict one fails when any record
   * could not be read or was damaged, so a caller deciding something permanent never takes "nobody spoke" for "nothing
   * could be read".
   */
  readonly strict?: boolean;
}

/**
 * The most bytes one log-page answer may weigh, JSON-encoded: 1 MiB.
 *
 * A page was bounded only by an event count, and 2,000 events with big tool results are many megabytes in one answer
 * that the daemon reads, scrubs and encodes on its one thread and a phone then has to download. The daemon cuts a page
 * by whole records once it would pass this (`start` moves to where the cut fell, so the next older read continues
 * there), and the app and a CI check read the same number from here rather than restating it.
 */
export const LOG_PAGE_MAX_BYTES = 1_048_576;

/**
 * Log pages are whole records meeting at `start`; a stale file token is `409 log_cursor_stale` (R266, kept half).
 *
 * `end` is the byte after the last WHOLE record the read went through (a record the harness is still writing is never
 * served, and `end` stops before it): the cursor a forward read (`?from=<end>&file=<file>`) resumes at, so it
 * neither serves a record twice nor skips one. v2 added it as a required field and kept no v1 spelling.
 */
export const LogPageSchema = z.strictObject({
  v: z.literal(2),
  ferret: FerretIdSchema,
  log: z.string(),
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  file: z.string().min(1),
  offsets: z.array(z.number().int().nonnegative()).readonly().optional(),
  /** Present (`true`) only when one record alone passed {@link LOG_PAGE_MAX_BYTES} and its long bodies were cut; the log says where. */
  truncated: z.boolean().optional(),
});
export type LogPage = z.infer<typeof LogPageSchema>;

export const LogSearchMatchSchema = z.strictObject({
  offset: z.number().int().nonnegative(),
  role: z.string().min(1),
  kind: z.string().min(1),
  snippet: z.string(),
  at: z.string().optional(),
});

export const LogSearchSchema = z.strictObject({
  v: z.literal(1),
  ferret: FerretIdSchema,
  query: z.string().min(1),
  file: z.string().min(1),
  matches: z.array(LogSearchMatchSchema).readonly(),
  truncated: z.boolean(),
});
export type LogSearch = z.infer<typeof LogSearchSchema>;

export interface LogSearchOptions {
  readonly who?: 'all' | 'me' | 'agent';
  readonly tools?: boolean;
  readonly limit?: number;
}
export interface LogPageOptions {
  readonly before?: number;
  readonly from?: number;
  readonly limit?: number;
  readonly file?: string;
}
export interface MessagesTailOptions {
  readonly through?: string;
  readonly limit?: number;
}

export const TRANSCRIPT_IMAGE_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;

/**
 * AN IMAGE IN A FERRET'S TRANSCRIPT, AS SOMETHING A CHAT CAN ASK FOR.
 *
 * The chat reads a ferret's transcript as the text of `GET /v1/ferrets/:ferretId/logs`, and an image does
 * not fit in text: a pasted screenshot is megabytes of base64 the daemon deliberately never parses
 * (`packages/daemon/src/lib/transcript/large-strings.ts`). So the log carries a MARKER where an image
 * was, and the marker names a HANDLE the daemon resolves back to the image's bytes on request.
 *
 * A HANDLE NAMES A RECORD, NEVER A BYTE RANGE. It is the byte offset and length of the one transcript
 * record the image is in, plus which image of that record it is. The daemon re-reads that record,
 * proves it IS a whole record its parser emitted, and takes the image's bytes from what the parser
 * found there — so a caller can never point the route at arbitrary bytes of the file, only at an image
 * the ferret actually holds. The ordinal counts images in the order {@link TranscriptImageHandle}'s
 * producer walks the record's events: attachments and tool-result image blocks alike, one owner
 * (`packages/daemon/src/lib/transcript/images.ts`), which both the log renderer and the route call.
 *
 * THE MARKER IS ADDITIVE. An attachment line still starts with its kind (`image`), and a client that
 * does not know markers reads `image [fy-image 4096.3145728.0 image/png]` as the same word plus a
 * bracket it shows or hides as before.
 *
 * THE ANSWER IS TEXT. Every carrier — direct included — crosses the session tunnel, whose answer
 * body is a string (docs/relay-protocol.md, `res`), so the route answers JSON with the image's base64,
 * like the attachment download does, and the tunnel splits a large one into parts.
 */
/** The image types a chat paints. Anything else in a transcript stays a text label. */
export type TranscriptImageMediaType = (typeof TRANSCRIPT_IMAGE_MEDIA_TYPES)[number];

/** The largest record a handle may name: the daemon's own transcript read bound. */
export const MAX_TRANSCRIPT_IMAGE_RECORD_BYTES = 32 * 1024 * 1024;
/** More images than this in one record is not a transcript, it is an attack on the walk. */
export const MAX_TRANSCRIPT_IMAGE_ORDINAL = 255;

export interface TranscriptImageHandle {
  /** Where the record starts in the session's transcript file. */
  readonly recordOffset: number;
  /** The record's length in bytes, excluding its newline. */
  readonly recordLength: number;
  /** Which image of the record, from 0. */
  readonly ordinal: number;
}

const HANDLE = /^(0|[1-9][0-9]{0,15})\.([1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,2})$/u;

/** `4096.3145728.0`: record offset, record length, ordinal. */
export const formatTranscriptImageHandle = (handle: TranscriptImageHandle): string =>
  `${String(handle.recordOffset)}.${String(handle.recordLength)}.${String(handle.ordinal)}`;

/** The handle `text` spells, or `undefined` for anything that is not exactly one. Total. */
export const parseTranscriptImageHandle = (text: string): TranscriptImageHandle | undefined => {
  const match = HANDLE.exec(text);
  if (match === null) return undefined;
  const recordOffset = Number(match[1]);
  const recordLength = Number(match[2]);
  const ordinal = Number(match[3]);
  if (!Number.isSafeInteger(recordOffset) || !Number.isSafeInteger(recordOffset + recordLength)) return undefined;
  if (recordLength > MAX_TRANSCRIPT_IMAGE_RECORD_BYTES || ordinal > MAX_TRANSCRIPT_IMAGE_ORDINAL) return undefined;
  return { recordOffset, recordLength, ordinal };
};

export const isTranscriptImageMediaType = (value: unknown): value is TranscriptImageMediaType =>
  (TRANSCRIPT_IMAGE_MEDIA_TYPES as readonly unknown[]).includes(value);

/** One image a log line names. `mediaType` is what the transcript declared: a hint, never proof. */
export interface TranscriptImageMarker {
  readonly handle: TranscriptImageHandle;
  readonly mediaType?: TranscriptImageMediaType;
}

const MARKER_PREFIX = '[fy-image ';
const MARKER = /\[fy-image ([0-9.]+) ([a-z/-]+)\]/gu;

/** `[fy-image 4096.3145728.0 image/png]`; an undeclared or unknown type is spelled `-`. */
export const formatTranscriptImageMarker = (marker: TranscriptImageMarker): string =>
  `${MARKER_PREFIX}${formatTranscriptImageHandle(marker.handle)} ${marker.mediaType ?? '-'}]`;

/**
 * `text` with every well-formed marker taken out, and the images they named in order. A malformed
 * marker is left in the text as it was: it is somebody's words, not ours. Whitespace a marker leaves
 * at the end of a line or of the text is trimmed so a marker-only line disappears.
 */
export const splitTranscriptImageMarkers = (
  text: string,
): { readonly text: string; readonly images: readonly TranscriptImageMarker[] } => {
  if (!text.includes(MARKER_PREFIX)) return { text, images: [] };
  const images: TranscriptImageMarker[] = [];
  const stripped = text.replace(MARKER, (whole, spelled: string, type: string) => {
    const handle = parseTranscriptImageHandle(spelled);
    if (handle === undefined || (type !== '-' && !isTranscriptImageMediaType(type))) return whole;
    images.push(type === '-' ? { handle } : { handle, mediaType: type as TranscriptImageMediaType });
    return '';
  });
  if (images.length === 0) return { text, images };
  return {
    text: stripped
      .split('\n')
      .map(line => line.trimEnd())
      .join('\n')
      .replace(/\n+$/u, '')
      .trimEnd(),
    images,
  };
};

/** The route one image is read from. The handle is URL-safe by construction. */
export const transcriptImagePath = (ferretId: string, handle: TranscriptImageHandle): string =>
  `/v1/ferrets/${encodeURIComponent(ferretId)}/transcript-images/${formatTranscriptImageHandle(handle)}`;

/**
 * The answer for one transcript image: its bytes as padded base64 and the type read from the bytes themselves, never
 * the transcript's claim (G162: a handle addresses only a record re-parsed by the harness parser).
 */
export const TranscriptImageDownloadSchema = z.strictObject({
  image: z.strictObject({
    handle: z.string().regex(HANDLE),
    mediaType: z.enum(TRANSCRIPT_IMAGE_MEDIA_TYPES),
    byteLength: z.number().int().positive(),
  }),
  base64: z.string().min(4),
});
export type TranscriptImageDownload = z.infer<typeof TranscriptImageDownloadSchema>;
