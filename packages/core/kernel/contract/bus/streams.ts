import type { Brand } from '@ferretry/std';
import type { PluginId } from '../ids.ts';
import type { BusPayload } from './api.ts';
import type { BusError } from './errors.ts';

/**
 * Streams: an ordered feed one side serves and the other follows (a ferret's tail, a job's output, later a terminal).
 *
 * EXACTLY ONCE BY VERSION. Every item carries a version `(epoch, seq)`; seq rises by one per item inside an epoch. The
 * follower keeps the last version it holds and resumes from it after a reconnect or a restart, and drops any item at
 * or under it. The epoch is the DATA's (a Tail log's epoch, bumped when it is rebuilt, CORE-31), not the process's: a
 * process restart over durable data resumes in the same epoch.
 *
 * NEVER A SILENT GAP. A resume the server cannot honour (older than what it keeps, or from another epoch) is answered
 * with ONE `stream-reset`: the state at a version, in one bounded page (`maxResetPageBytes`). `more` says older state
 * exists; it is read by a request, never pushed. Items then continue after the reset's version.
 *
 * BACKPRESSURE BY CREDIT. The opener grants a window of items; the server sends no more than it holds credit for and
 * the follower grants more as it consumes. A slow follower slows its server, never the host.
 *
 * Same shape as the Device Sync version (`host/session/wire/sync-frames.ts`), so a Tail version crosses to a device as is.
 */
export interface StreamVersion {
  readonly epoch: number;
  readonly seq: number;
}

/** Where a follower starts: after the last version it holds, or from the server's current state (`none`). */
export type StreamFrom = StreamVersion | 'none';

/**
 * A stream's id, minted by the opening side's engine, unique on its bus while open. A resume is a NEW open from a
 * version, so an id never outlives its bus and no caller picks one.
 */
export type StreamId = Brand<string, 'BusStreamId'>;

/** Follower → server: start or resume one stream, with a first window of credit (≤ `maxStreamWindow`). */
export interface StreamOpenFrame {
  readonly t: 'stream-open';
  readonly stream: StreamId;
  /** Who follows: stream caps are kept per caller, as requests are. */
  readonly caller: PluginId;
  readonly topic: string;
  readonly from: StreamFrom;
  readonly window: number;
}

/** Server → follower: one item, in version order. */
export interface StreamItemFrame {
  readonly t: 'stream-item';
  readonly stream: StreamId;
  readonly version: StreamVersion;
  readonly body: BusPayload;
}

/** Server → follower: the resume could not be honoured; `page` is the state at `version`, in one bounded page. */
export interface StreamResetFrame {
  readonly t: 'stream-reset';
  readonly stream: StreamId;
  readonly version: StreamVersion;
  readonly page: BusPayload;
  readonly more: boolean;
}

/** Follower → server: room for `n` more items. */
export interface StreamCreditFrame {
  readonly t: 'stream-credit';
  readonly stream: StreamId;
  readonly n: number;
}

/** Server → follower: the stream is over, finished (`error` absent) or with an error value. */
export interface StreamEndFrame {
  readonly t: 'stream-end';
  readonly stream: StreamId;
  readonly error?: BusError;
}

/** Follower → server: stop sending; the server answers nothing more for this id. */
export interface StreamCloseFrame {
  readonly t: 'stream-close';
  readonly stream: StreamId;
}

export type StreamFrame =
  | StreamOpenFrame
  | StreamItemFrame
  | StreamResetFrame
  | StreamCreditFrame
  | StreamEndFrame
  | StreamCloseFrame;

/** What a follower is handed, already in order and de-duplicated by version. */
export type StreamEvent<Item extends BusPayload, Page extends BusPayload> =
  | { readonly kind: 'item'; readonly version: StreamVersion; readonly body: Item }
  | { readonly kind: 'reset'; readonly version: StreamVersion; readonly page: Page; readonly more: boolean }
  | { readonly kind: 'end'; readonly error?: BusError };

export type StreamListener<Item extends BusPayload, Page extends BusPayload> = (event: StreamEvent<Item, Page>) => void;
