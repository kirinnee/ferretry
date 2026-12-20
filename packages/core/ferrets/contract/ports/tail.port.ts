import type { TailEvent, TailFeed, TailRecord } from '../tail/feed.ts';
import type { FerretId } from '../ids.ts';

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
}
