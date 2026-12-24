import type { TailEvent, TailFeed, TailRecord } from '../tail/feed.ts';
import type {
  TailAfterView,
  TailAroundPlace,
  TailAroundView,
  TailBefore,
  TailOlderResult,
  TailPageView,
  TailRecordView,
  TailSearchQuery,
  TailSearchView,
} from '../tail/older.ts';
import type { FerretId } from '../ids.ts';
import type { TailDelivery } from '../tail/delivery.ts';
import type { TailSendAccess } from '../tail/send-access.ts';

/**
 * One ferret's tail as a SYNCHRONOUS view, backed by the mirror's window: what a reader that answers at once (a Device Sync
 * source: head, since, snapshot) needs where {@link TailFeed} is async.
 */
export interface FerretTailView {
  /** Every record the window holds now, oldest first. */
  all(): readonly TailRecord[];
  /** Hears each record the window takes and each reset it makes, until the returned function is called. */
  subscribe(listener: (event: TailEvent) => void): () => void;
}

/** What the ferrets port publishes of the process proof. */
export interface TailProcess {
  /** One bracket step for this ferret; `true` when the process was read the same on both sides of a fence that was answered. */
  observe(ferret: FerretId): Promise<boolean>;
  /** The process proved to have written this transcript row, or `undefined` (not proved, never "none"). */
  processOf(ferret: FerretId, record: Pick<TailRecord, 'version' | 'source'>): string | undefined;
}

/** Whether the Tail host answers at all: the difference between a conversation with no words yet and one nobody can read now. */
export interface TailHostStanding {
  /** `true` from the moment the host is parked (it kept ending) until it is up again. */
  down(): boolean;
  /** Hears each time it becomes down, until the returned function is called. */
  onDown(listener: () => void): () => void;
  /**
   * Resolves once this daemon can say what this ferret's conversation holds: its first rows are in, it has no tail, or the
   * host cannot give them (there is none, it is parked, or they take too long). Never rejects. Only a daemon that has just
   * started lets anyone wait, and only for the ferret asked about.
   */
  ready(ferret: FerretId): Promise<void>;
  /** The wait for this ferret ended before its first rows were in, and they still are not: an empty tail is no empty conversation. */
  late(ferret: FerretId): boolean;
}

/** The conversation, published to the plugins that read a ferret's conversation as it grows (Voice, Conversation, Device Sync). */
export interface TailApi {
  /**
   * Additive (FT-7b): the TailFeed of every ferret's tail, as the daemon mirrors it from the Tail host. A consumer builds against
   * THIS and never learns whether the records come from a host on this machine or another one. Absent until the daemon has wired
   * its mirror.
   */
  readonly tailFeed?: TailFeed;
  /** Additive (FT-7b): the synchronous view of one ferret's tail, or `undefined` when it has none. Absent until the mirror is wired. */
  readonly tailView?: (ferret: FerretId) => FerretTailView | undefined;
  /** The followed ferret's delivery lane; absent when it has no Tail. Its health is admission only. */
  readonly tailSend?: (ferret: FerretId) => TailSendAccess | undefined;
  /**
   * Additive (FT-25, old rows): the newest `max` (1 to 50) records BEFORE a version, oldest first, read from the Tail's log, so it
   * reaches past the window and answers for a ferret that has no tail attached any more (an ended one). No version: the newest.
   * Never an empty page for a log that did not answer: a failure comes back with its word and its sentence. Absent until the
   * daemon has wired its mirror.
   */
  readonly tailPage?: (
    ferret: FerretId,
    before: TailBefore | undefined,
    max: number,
  ) => Promise<TailOlderResult<TailPageView>>;
  /** Additive (FT-25): the next `max` (1 to 50) records AFTER a version or a record id, oldest first: the mirror image of `tailPage`. */
  readonly tailAfter?: (ferret: FerretId, after: TailBefore, max: number) => Promise<TailOlderResult<TailAfterView>>;
  /**
   * Additive (FT-25): the rows around the line of transcript file `identity` that STARTS at `offset`, or around one record by its id
   * (a search hit), with `before` (1 to 25) rows below it and `after` (0 to 25) above. A place the log does not hold is the failure
   * `unknown-place`, an unknown record id `unknown-row`; never the nearest row.
   */
  readonly tailAround?: (
    ferret: FerretId,
    place: TailAroundPlace,
    before: number,
    after: number,
  ) => Promise<TailOlderResult<TailAroundView>>;
  /**
   * Additive (X15, search): one bounded look through the log's rows, newest first, for the ones that may hold `query.text` (see
   * {@link TailSearchView}). Needs no tail, so an ended ferret answers like a live one. The caller masks and decides what is a hit.
   */
  readonly tailSearch?: (ferret: FerretId, query: TailSearchQuery) => Promise<TailOlderResult<TailSearchView>>;
  /**
   * Additive (tail proof identity): which harness PROCESS wrote a transcript row, proved by brackets of identical process-identity reads
   * around two fences of the Tail host (see `tail/lib/process-spans.ts`), bound to the SAME attachment, the same proved source file and the same source generation (a row of another source, imported after an attach, or ingested again after the file changed under the same path, is never inside an earlier span). `observe` takes one bracket step (call it when the answer
   * is needed: there is no timer); `processOf` answers `undefined` for anything not proved, a row of another source (a pane, a protocol
   * echo) and a ferret placed on another machine. It is in memory: a restart forgets it, and later rows are proved again.
   */
  readonly tailProcess?: TailProcess;
  /** Additive: whether the Tail host is down now. Absent until the daemon has wired its mirror. */
  readonly tailHost?: TailHostStanding;
  /** Additive (FT-25): one record whole by id, from the log; the stored words, which may be a cut text (it says so). */
  readonly tailRecord?: (ferret: FerretId, recordId: string) => Promise<TailOlderResult<TailRecordView>>;
  /**
   * Additive (FT-A2c): the Mailbox gives Ferrets the way to put one tail attempt on a channel (the MCP server's push, the
   * pane). The latest one stands until its returned function is called. Absent until the daemon has wired the Tail host's send.
   */
  readonly registerTailDelivery?: (delivery: TailDelivery) => () => void;
}
