/**
 * What the daemon and a Tail host say to each other over the process bus (FT-7b). The daemon is the bus's HOST end and asks;
 * the Tail host is the PROCESS end and answers, serves one stream per ferret and announces register changes.
 *
 *   - `tails.attach` / `tails.detach`: which ferrets the host tails, which transcript file each one reads and what it is. A repeat is
 *     harmless (`none`): the host keeps what it has.
 *   - `tails.resume`: what the host holds NOW: its boot and the newest committed version of every ferret it tails. The daemon's
 *     mirror asks for nothing older than what it already has (resume by version). A ferret whose log did not answer is
 *     listed in `unreadable`, never left out: an empty log and a failed read are different answers.
 *   - `tails.look`: one masked look at a ferret's pane (the daemon's turn watch already took it), handed to that ferret's tail as a pane
 *     input. Only a ferret the host tails takes one (`no-tail`), and a look older than `LOOK_MAX_AGE_MS` is `stale`: the next one is newer.
 *   - `tails.read`: one page (at most 50 rows, fewer when the answer would be too big) of a ferret's COMMITTED log after a
 *     version. It is how a mirror catches up: it pages from the version it holds until it reaches the head it was told of.
 *   - stream `tails.live`: ONE stream for every ferret (a bus allows a caller 128 streams and a host serves 300 tails), carrying
 *     each newly committed record as `{ ferretId, record }` in the order the host committed them. It is a doorbell with the
 *     record in it, not the log: its version is the host's own running count, so a mirror that misses items (a drop, a restart,
 *     falling behind its small ring) is told `lost` and catches every ferret up from the log by version.
 *   - event `tails.registers`: a ferret's registers changed (small, live, only the newest value matters).
 *   - `tails.send`, events `tails.settled` and `tails.proof`: one attempt to put words into a ferret's harness, and what came of it
 *     (contract/tail/send-wire.ts owns those shapes: Mailbox reads them from the contract).
 *
 * Payloads are plain JSON types (type aliases, not interfaces) so the bus's `Unsendable` check can read them, and every body
 * the host receives is parsed by the schema beside its type: nothing typed is trusted because it arrived.
 */
import type { Cancel } from '@ferretry/kernel/contract';
import type { BusApi, BusPayload, BusResult, StreamFrom, StreamVersion } from '@ferretry/kernel/contract/bus';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import {
  RECORD_ID_MAX,
  RECORD_IDENTITY,
  RecordFieldsSchema,
  type RecordFields,
  type TailRecord,
  type TailRecordKind,
  type TailsSendApi,
} from '../../contract/index.ts';

const count = z.number().int().nonnegative();
const KINDS = [
  'assistant-text',
  'tool-call',
  'tool-result',
  'user',
  'turn',
  'error',
  'note',
] as const satisfies readonly TailRecordKind[];

const FerretNameSchema = z.string().min(1).max(64);
export const WireRecordSchema = z.object({
  recordId: z.string().min(1).max(RECORD_ID_MAX),
  epoch: count,
  seq: count,
  kind: z.enum(KINDS),
  text: z.string().optional(),
  tool: z.object({ name: z.string(), id: z.string() }).optional(),
  at: z.string().optional(),
  // The row's own fields (contract/tail/record-fields.ts): each as the contract spells it.
  ...RecordFieldsSchema.shape,
});
export type WireRecord = z.infer<typeof WireRecordSchema>;

export const AttachSchema = z.object({
  ferretId: FerretNameSchema,
  harness: z.string().min(1).max(64),
  file: z.string().min(1).max(4096),
  /** What the file is, when it is not the harness's own transcript: it chooses the translator. */
  format: z.string().min(1).max(64).optional(),
  /** Set when `file` is a database: the session of it this ferret is in. */
  session: z.string().min(1).max(256).optional(),
  /** The file the ferret leaves was not said to be written to its end in time: the switch writes a gap for what may be missing. */
  unsettled: z.literal(true).optional(),
});
export const FerretOnlySchema = z.object({ ferretId: FerretNameSchema });
export const ReadSchema = z.object({ ferretId: FerretNameSchema, epoch: count, after: count });

/** A page of old rows: 1 to 50 of them. `before` is a log version (never a host's own count); `null` asks for the newest. */
export const PageSchema = z.object({
  ferretId: FerretNameSchema,
  before: z
    .union([
      z.strictObject({ epoch: count, seq: count }),
      z.strictObject({ recordId: z.string().min(1).max(RECORD_ID_MAX) }),
    ])
    .nullable(),
  max: z.number().int().min(1).max(50),
});
const CursorSchema = z.union([
  z.strictObject({ epoch: count, seq: count }),
  z.strictObject({ recordId: z.string().min(1).max(RECORD_ID_MAX) }),
]);
/** The rows after a version or a record id: 1 to 50 of them. */
export const AfterSchema = z.object({
  ferretId: FerretNameSchema,
  after: CursorSchema,
  max: z.number().int().min(1).max(50),
});
/**
 * The rows around a place: the line of a transcript file that STARTS at `offset` (`identity` is the file's, 16 hex, never a path), or
 * one record by its id (a search hit). Exactly one of the two; a body that names both is refused.
 */
const AroundCounts = { before: z.number().int().min(1).max(25), after: z.number().int().min(0).max(25) };
export const AroundSchema = z.union([
  z.strictObject({
    ferretId: FerretNameSchema,
    identity: z.string().regex(/^[0-9a-f]{16}$/u),
    offset: count,
    ...AroundCounts,
  }),
  z.strictObject({ ferretId: FerretNameSchema, recordId: z.string().min(1).max(512), ...AroundCounts }),
]);
/** The most characters a search asks for: the chat's own bound. */
export const SEARCH_TEXT_MAX = 200;
/**
 * One bounded look through a ferret's log for rows that may hold `query`: the kinds that may answer, and where to start (`before`: the
 * version a look ended at; `null`: the newest row).
 */
export const SearchSchema = z.object({
  ferretId: FerretNameSchema,
  query: z.string().min(1).max(SEARCH_TEXT_MAX),
  kinds: z
    .array(z.enum(['user', 'assistant-text', 'tool-call', 'tool-result']))
    .min(1)
    .max(4),
  before: z.strictObject({ epoch: count, seq: count }).nullable(),
});
export const RecordRequestSchema = z.object({
  ferretId: FerretNameSchema,
  recordId: z.string().min(1).max(RECORD_ID_MAX),
});
/** The longest masked screen a look may carry: the live readout's status window is 4,096 characters; this leaves room and no more. */
export const LOOK_TEXT_MAX = 16 * 1024;
/** A look older than this when the host gets it is refused: the next one is newer, and an old one must not wait ahead of a file read. */
export const LOOK_MAX_AGE_MS = 10_000;
export const LookSchema = z.object({
  ferretId: FerretNameSchema,
  at: InstantSchema,
  look: z.string().max(LOOK_TEXT_MAX),
});
export type HeadWire = { readonly epoch: number; readonly seq: number };
export const DetachReplySchema = z
  .object({
    head: z.object({ epoch: count, seq: count }).nullable(),
    unread: z.literal(true).optional(),
    /** The file the detach read through its final EOF, as its rows name it (16 lowercase hex): only with a complete read, only when the reader proved it. Never a path. */
    source: z.string().regex(RECORD_IDENTITY).optional(),
  })
  .refine(reply => reply.source === undefined || reply.unread !== true, {
    message: 'a source goes only with a complete read',
  });
export type DetachWire = z.infer<typeof DetachReplySchema>;
/** A fence: the log head once the transcript was read to its current end (`null`: no row yet). Every row at or below it was written before the fence. */
export const FenceReplySchema = z.object({
  head: z.object({ epoch: count, seq: count }).nullable(),
  /** The file the fence read through its final EOF, as its rows name it (16 lowercase hex); absent when the reader had no proof of which file it was. Never a path. */
  source: z.string().regex(RECORD_IDENTITY).optional(),
  /** Names the ATTACHMENT the fence was taken on: every attach (a new file, a new translator, a re-attach) is another one, so two fences with the same value saw one uninterrupted attachment. */
  attachment: z.string().min(1).max(200),
  /** The source generation of the followed file: it moves on every change of what the tap follows (a switch at one path A -> B -> A, a file rewritten in place), so two fences with the same value read one uninterrupted file. */
  generation: count,
});
export type FenceWire = z.infer<typeof FenceReplySchema>;
/** What the live stream carries: a committed record of one ferret, or the news that items were skipped. */
export type LiveWire = { readonly ferretId: string; readonly record: WireRecord } | { readonly lost: true };
export const LiveSchema = z.union([
  z.object({ ferretId: FerretNameSchema, record: WireRecordSchema }),
  z.object({ lost: z.literal(true) }),
]);
export type ResumeWire = {
  readonly boot: string;
  /** Mutable arrays: a bus payload is JSON, and JSON arrays are not read-only. */
  readonly ferrets: {
    readonly ferretId: string;
    readonly epoch: number;
    readonly seq: number;
    /** The ferret's registers as saved text, so a mirror that missed the changes while the link was down has them. */
    readonly registers: string;
  }[];
  /** Ferrets the host tails whose log did not answer: not empty and not lost, so the daemon asks again. Absent from an older host. */
  readonly unreadable?: string[];
};
export type ReadWire = { readonly records: WireRecord[]; readonly gapBefore: boolean };
/**
 * The rows before a version, oldest first (the newest `max` of them), and what lies below them: `more`, `start` (the very first
 * record) or `gone` (nothing below, but the log does not begin at its first record: swept or rebuilt, NOT the beginning).
 * `head` is the log's newest version now, so a caller sees an epoch move; `null`: the log holds nothing.
 */
export type PageWire = {
  readonly records: WireRecord[];
  readonly below: 'more' | 'start' | 'gone';
  readonly head: HeadWire | null;
};
export type AfterWire = {
  readonly records: WireRecord[];
  readonly above: 'more' | 'head';
  readonly head: HeadWire | null;
};
/** `hit`: the first record of the line at the place, or `null` when the log holds no line that starts there (then no rows). */
export type AroundWire = {
  readonly records: WireRecord[];
  readonly hit: string | null;
  readonly below: 'more' | 'start' | 'gone';
  readonly above: 'more' | 'head';
  readonly head: HeadWire | null;
};
/** The rows of one look, NEWEST first, that may hold the words; `more`: where the next look starts (`null`: the log's start). */
export type SearchWire = {
  readonly records: WireRecord[];
  readonly more: HeadWire | null;
  readonly scanned: number;
};
/** One record whole, or `null` when that id was never stored. A cut text says so in the record's own `clipped`. */
export type RecordWire = { readonly record: WireRecord | null };
export type RegistersWire = { readonly ferretId: string; readonly registers: string };
/** The page of a reset: nothing, because a reset says "you missed items", and the mirror fetches what it needs by version. */
type ResetPage = { readonly records: WireRecord[] };

/**
 * What the Tail host hands the bus engine, as the contract spells it. They are the engine's own shapes (`EngineMethod`,
 * `RawHandler`, `StreamSource` in `@ferretry/kernel/bus`), written out here so this package imports only the contract:
 * the engine takes a value of these types as it is, and a change on either side fails the compiler where they meet.
 */
export interface TailMethod {
  readonly effect: 'none';
}
export type TailHandler = (body: BusPayload) => Promise<BusResult<BusPayload>>;
export interface TailStreamItem {
  readonly version: StreamVersion;
  readonly body: BusPayload;
}
export type TailStreamStart =
  | { readonly kind: 'resume'; readonly after: StreamVersion | null }
  | { readonly kind: 'reset'; readonly version: StreamVersion; readonly page: BusPayload; readonly more: boolean };
/** The topic every ferret's records are served under. */
export const LIVE_TOPIC = 'tails.live';

export interface TailStreamSource {
  start(from: StreamFrom, caller: string): TailStreamStart;
  read(after: StreamVersion | null, max: number): readonly TailStreamItem[];
  watch(wake: () => void): Cancel;
}

export interface TailsApi extends BusApi {
  readonly methods: {
    readonly 'tails.attach': {
      readonly request: z.infer<typeof AttachSchema>;
      readonly response: HeadWire | null;
      readonly effect: 'none';
    };
    readonly 'tails.detach': {
      readonly request: z.infer<typeof FerretOnlySchema>;
      readonly response: DetachWire;
      readonly effect: 'none';
    };
    /** Read the transcript to its current end and answer the log head: the line between what was written before and after (refused when it could not be read whole). */
    readonly 'tails.fence': {
      readonly request: z.infer<typeof FerretOnlySchema>;
      readonly response: FenceWire;
      readonly effect: 'none';
    };
    readonly 'tails.resume': { readonly request: null; readonly response: ResumeWire; readonly effect: 'none' };
    /** One masked look at a ferret's pane, handed to its tail as a pane input; the answer says only that the host took it. */
    readonly 'tails.look': {
      readonly request: z.infer<typeof LookSchema>;
      readonly response: null;
      readonly effect: 'none';
    };
    readonly 'tails.read': {
      readonly request: z.infer<typeof ReadSchema>;
      readonly response: ReadWire;
      readonly effect: 'none';
    };
    readonly 'tails.page': {
      readonly request: z.infer<typeof PageSchema>;
      readonly response: PageWire;
      readonly effect: 'none';
    };
    readonly 'tails.after': {
      readonly request: z.infer<typeof AfterSchema>;
      readonly response: AfterWire;
      readonly effect: 'none';
    };
    readonly 'tails.around': {
      readonly request: z.infer<typeof AroundSchema>;
      readonly response: AroundWire;
      readonly effect: 'none';
    };
    readonly 'tails.search': {
      readonly request: z.infer<typeof SearchSchema>;
      readonly response: SearchWire;
      readonly effect: 'none';
    };
    readonly 'tails.record': {
      readonly request: z.infer<typeof RecordRequestSchema>;
      readonly response: RecordWire;
      readonly effect: 'none';
    };
  } & TailsSendApi['methods'];
  readonly events: { readonly 'tails.registers': RegistersWire } & TailsSendApi['events'];
  readonly streams: { readonly 'tails.live': { readonly item: LiveWire; readonly page: ResetPage } };
}

/** The row's own fields of a record, as the wire spells them (arrays copied: a wire body is plain JSON). */
const fieldsToWire = (record: RecordFields): Partial<WireRecord> => ({
  ...(record.by === undefined ? {} : { by: record.by }),
  ...(record.source === undefined ? {} : { source: record.source }),
  ...(record.clipped === undefined ? {} : { clipped: record.clipped }),
  ...(record.images === undefined ? {} : { images: [...record.images] }),
  ...(record.failed === undefined ? {} : { failed: record.failed }),
  ...(record.startedAt === undefined ? {} : { startedAt: record.startedAt }),
  ...(record.app === undefined ? {} : { app: record.app as WireRecord['app'] }),
  ...(record.sent === undefined ? {} : { sent: record.sent }),
});

/** The row's own fields of a wire record (already parsed). */
const fieldsOfWire = (wire: WireRecord): RecordFields => ({
  ...(wire.by === undefined ? {} : { by: wire.by }),
  ...(wire.source === undefined ? {} : { source: wire.source }),
  ...(wire.clipped === undefined ? {} : { clipped: wire.clipped }),
  ...(wire.images === undefined ? {} : { images: wire.images }),
  ...(wire.failed === undefined ? {} : { failed: wire.failed }),
  ...(wire.startedAt === undefined ? {} : { startedAt: wire.startedAt as RecordFields['startedAt'] }),
  ...(wire.app === undefined ? {} : { app: wire.app }),
  ...(wire.sent === undefined ? {} : { sent: wire.sent }),
});

export const toWire = (record: TailRecord): WireRecord => ({
  recordId: record.recordId,
  epoch: record.version.epoch,
  seq: record.version.seq,
  kind: record.kind,
  ...(record.text === undefined ? {} : { text: record.text }),
  ...(record.tool === undefined ? {} : { tool: record.tool }),
  ...(record.at === undefined ? {} : { at: record.at }),
  ...fieldsToWire(record),
});

export const fromWire = (wire: WireRecord): TailRecord => ({
  recordId: wire.recordId,
  version: { epoch: wire.epoch, seq: wire.seq },
  kind: wire.kind,
  ...(wire.text === undefined ? {} : { text: wire.text }),
  ...(wire.tool === undefined ? {} : { tool: wire.tool }),
  ...(wire.at === undefined ? {} : { at: wire.at as TailRecord['at'] }),
  ...fieldsOfWire(wire),
});
