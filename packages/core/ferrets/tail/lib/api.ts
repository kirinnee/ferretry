/**
 * What the daemon and a Tail host say to each other over the process bus (FT-7b). The daemon is the bus's HOST end and asks;
 * the Tail host is the PROCESS end and answers, serves one stream per ferret and announces register changes.
 *
 *   - `tails.attach` / `tails.detach`: which ferrets the host tails and which transcript file each one reads. A repeat is
 *     harmless (`none`): the host keeps what it has.
 *   - `tails.resume`: what the host holds NOW: its boot and the newest committed version of every ferret it tails. The daemon's
 *     mirror asks for nothing older than what it already has (resume by version). A ferret whose log did not answer is
 *     listed in `unreadable`, never left out: an empty log and a failed read are different answers.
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
import { z } from 'zod';
import type { TailRecord, TailRecordKind, TailsSendApi } from '../../contract/index.ts';

const count = z.number().int().nonnegative();
const KINDS = [
  'assistant-text',
  'tool-call',
  'tool-result',
  'user',
  'turn',
] as const satisfies readonly TailRecordKind[];

const FerretNameSchema = z.string().min(1).max(64);
export const WireRecordSchema = z.object({
  recordId: z.string().min(1).max(512),
  epoch: count,
  seq: count,
  kind: z.enum(KINDS),
  text: z.string().optional(),
  tool: z.object({ name: z.string(), id: z.string() }).optional(),
  at: z.string().optional(),
});
export type WireRecord = z.infer<typeof WireRecordSchema>;

export const AttachSchema = z.object({
  ferretId: FerretNameSchema,
  harness: z.string().min(1).max(64),
  file: z.string().min(1).max(4096),
});
export const FerretOnlySchema = z.object({ ferretId: FerretNameSchema });
export const ReadSchema = z.object({ ferretId: FerretNameSchema, epoch: count, after: count });

/** A page of old rows: 1 to 50 of them. `before` is a log version (never a host's own count); `null` asks for the newest. */
export const PageSchema = z.object({
  ferretId: FerretNameSchema,
  before: z
    .union([z.strictObject({ epoch: count, seq: count }), z.strictObject({ recordId: z.string().min(1).max(512) })])
    .nullable(),
  max: z.number().int().min(1).max(50),
});
export const RecordRequestSchema = z.object({ ferretId: FerretNameSchema, recordId: z.string().min(1).max(512) });

export type HeadWire = { readonly epoch: number; readonly seq: number };
export const DetachReplySchema = z.object({
  head: z.object({ epoch: count, seq: count }).nullable(),
  unread: z.literal(true).optional(),
});
export type DetachWire = z.infer<typeof DetachReplySchema>;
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
/** One record whole, or `null` when that id was never stored. `shortened`: the stored text is a cut one of an original this long. */
export type RecordWire = { readonly record: WireRecord | null; readonly shortened?: { readonly length: number } };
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
    readonly 'tails.resume': { readonly request: null; readonly response: ResumeWire; readonly effect: 'none' };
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
    readonly 'tails.record': {
      readonly request: z.infer<typeof RecordRequestSchema>;
      readonly response: RecordWire;
      readonly effect: 'none';
    };
  } & TailsSendApi['methods'];
  readonly events: { readonly 'tails.registers': RegistersWire } & TailsSendApi['events'];
  readonly streams: { readonly 'tails.live': { readonly item: LiveWire; readonly page: ResetPage } };
}

export const toWire = (record: TailRecord): WireRecord => ({
  recordId: record.recordId,
  epoch: record.version.epoch,
  seq: record.version.seq,
  kind: record.kind,
  ...(record.text === undefined ? {} : { text: record.text }),
  ...(record.tool === undefined ? {} : { tool: record.tool }),
  ...(record.at === undefined ? {} : { at: record.at }),
});

export const fromWire = (wire: WireRecord): TailRecord => ({
  recordId: wire.recordId,
  version: { epoch: wire.epoch, seq: wire.seq },
  kind: wire.kind,
  ...(wire.text === undefined ? {} : { text: wire.text }),
  ...(wire.tool === undefined ? {} : { tool: wire.tool }),
  ...(wire.at === undefined ? {} : { at: wire.at as TailRecord['at'] }),
});
