import type { TailFeed } from '../tail/feed.ts';

/** The conversation feed, published to the plugins that read a ferret's conversation as it grows (Voice, Conversation). */
export interface TailApi {
  /**
   * Additive (FT-7b): the TailFeed of every ferret's tail, as the daemon mirrors it from the Tail host. A consumer builds against
   * THIS and never learns whether the records come from a host on this machine or another one. Absent until the daemon has wired
   * its mirror.
   */
  readonly tailFeed?: TailFeed;
}
