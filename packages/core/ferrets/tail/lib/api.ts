/**
 * What the daemon and a Tail host say to each other over the process bus (FT-7b). The daemon is the bus's HOST end and asks;
 * the Tail host is the PROCESS end and answers, serves one stream per ferret and announces register changes.
 *
 *   - `tails.attach` / `tails.detach`: which ferrets the host tails and which transcript file each one reads. A repeat is
 *     harmless (`none`): the host keeps what it has.
 *   - `tails.resume`: what the host holds NOW: its boot and the newest committed version of every ferret it tails. The daemon's
 *     mirror asks for nothing older than what it already has (resume by version).
 *   - `tails.warm`: load one ferret's hot window (lazily: nothing is loaded at boot, S4) and say its newest committed version.
 *   - `tails.read`: up to 50 older records from the log, for a reader that fell below the window (never pushed).
 *   - stream `tail.<ferret>`: records in version order; a resume the window cannot honour is ONE reset page.
 *   - event `tails.registers`: a ferret's registers changed (small, live, only the newest value matters).
 *
 * Payloads are plain JSON types (type aliases, not interfaces) so the bus's `Unsendable` check can read them, and every body
 * the host receives is parsed by the schema beside its type: nothing typed is trusted because it arrived.
 */
import type { Cancel } from '@ferretry/kernel/contract';
import type { BusApi, BusPayload, BusResult, StreamFrom, StreamVersion } from '@ferretry/kernel/contract/bus';
import { z } from 'zod';
import type { TailRecord, TailRecordKind } from '../../contract/index.ts';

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

export type HeadWire = { readonly epoch: number; readonly seq: number };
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
};
export type ReadWire = { readonly records: WireRecord[]; readonly gapBefore: boolean };
export type RegistersWire = { readonly ferretId: string; readonly registers: string };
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
export interface TailStreamSource {
  start(from: StreamFrom, caller: string): TailStreamStart;
  read(after: StreamVersion | null, max: number): readonly TailStreamItem[];
  watch(wake: () => void): Cancel;
}

/** The topic one ferret's records are served under. */
export const tailTopic = (ferret: string): string => `tail.${ferret}`;

export interface TailsApi extends BusApi {
  readonly methods: {
    readonly 'tails.attach': {
      readonly request: z.infer<typeof AttachSchema>;
      readonly response: HeadWire | null;
      readonly effect: 'none';
    };
    readonly 'tails.detach': {
      readonly request: z.infer<typeof FerretOnlySchema>;
      readonly response: null;
      readonly effect: 'none';
    };
    readonly 'tails.resume': { readonly request: null; readonly response: ResumeWire; readonly effect: 'none' };
    readonly 'tails.warm': {
      readonly request: z.infer<typeof FerretOnlySchema>;
      readonly response: HeadWire | null;
      readonly effect: 'none';
    };
    readonly 'tails.read': {
      readonly request: z.infer<typeof ReadSchema>;
      readonly response: ReadWire;
      readonly effect: 'none';
    };
  };
  readonly events: { readonly 'tails.registers': RegistersWire };
  readonly streams: { readonly [topic: string]: { readonly item: WireRecord; readonly page: ResetPage } };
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
