/**
 * ONE READ OF A TOPIC'S WATCHES, SHARED BY THE TWO PANELS THAT DRAW THEM (Work E16): the Watches tab and the Log tab's checks. A
 * client holds ONE read per topic: the first panel to ask starts it, a second joins it, and it is read again every
 * {@link TOPIC_WATCH_REFRESH_MS} and when the window gets focus again, so a quiet count and a last check never stay stale while the
 * page is open. The read stops with the last panel that listens.
 */

import type { PluginClient } from '@ferretry/kernel/manifest';
import { readTopicWatches, type TopicWatch } from './topic-watches.ts';

type Client = Pick<PluginClient, 'call'>;

export type TopicWatchesState =
  | { readonly kind: 'reading' }
  | { readonly kind: 'ready'; readonly watches: readonly TopicWatch[] }
  | { readonly kind: 'failed' };

/** How often the topic's watches are read again while a panel shows them. */
const TOPIC_WATCH_REFRESH_MS = 30_000;

const READING: TopicWatchesState = { kind: 'reading' };

/** Stays a store, not `useRead`: two panels (Watches, Log) join ONE read per topic, and it re-reads when the window regains focus. */
class SharedWatchRead {
  state: TopicWatchesState = READING;
  private readonly listeners = new Set<() => void>();
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly again = (): void => this.read();
  private turn = 0;

  constructor(
    private readonly client: Client,
    private readonly ask: string,
    private readonly onEmpty: () => void,
  ) {
    this.timer = setInterval(this.again, TOPIC_WATCH_REFRESH_MS);
    globalThis.addEventListener?.('focus', this.again);
    this.read();
  }

  join(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size > 0) return;
      this.turn += 1;
      clearInterval(this.timer);
      globalThis.removeEventListener?.('focus', this.again);
      this.onEmpty();
    };
  }

  read(): void {
    this.turn += 1;
    const turn = this.turn;
    const settle = (state: TopicWatchesState): void => {
      if (turn !== this.turn) return;
      this.state = state;
      for (const listener of this.listeners) listener();
    };
    readTopicWatches(this.client, this.ask).then(
      watches => settle({ kind: 'ready', watches }),
      () => settle({ kind: 'failed' }),
    );
  }
}

const READS = new WeakMap<Client, Map<string, SharedWatchRead>>();

const entryOf = (client: Client, ask: string): SharedWatchRead => {
  let byAsk = READS.get(client);
  if (byAsk === undefined) {
    byAsk = new Map();
    READS.set(client, byAsk);
  }
  const known = byAsk.get(ask);
  if (known !== undefined) return known;
  const table = byAsk;
  const made = new SharedWatchRead(client, ask, () => table.delete(ask));
  table.set(ask, made);
  return made;
};

/** Joins the topic's one read: `listener` is told on every change; the returned function leaves it. */
export const joinTopicWatches = (client: Client, ask: string, listener: () => void): (() => void) =>
  entryOf(client, ask).join(listener);

/** Reads them again now: a watch was just stopped. */
export const rereadTopicWatches = (client: Client, ask: string): void => READS.get(client)?.get(ask)?.read();

/** What the read says now (reading before the first answer). */
export const topicWatchesState = (client: Client, ask: string): TopicWatchesState =>
  READS.get(client)?.get(ask)?.state ?? READING;
