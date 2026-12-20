/**
 * ONE READ OF A TOPIC, SHARED BY EVERY PANEL THAT DRAWS IT (Work E16). The Tasks tab and the header's health line both draw the same
 * tree; each used to read it, and read it again on every board event. Here one runtime holds ONE read per topic: the first panel to
 * ask starts it, a second joins it, and a burst of board events is ONE re-read, a moment after the last one, and the read is repeated on focus and every 30 s. The read stops with the
 * last panel that listens.
 */

import { fetchTopicTree } from './topic-client.ts';
import type { TopicTreeResponse } from '../../contract/index.ts';
import type { BoardRuntime } from '../views/runtime.ts';

export type TopicTreeState =
  | { readonly kind: 'reading' }
  | { readonly kind: 'ready'; readonly read: TopicTreeResponse }
  | { readonly kind: 'failed' };

/** How long after the last board event the topic is read again: a burst of moves is one read, not one per event. */
export const TOPIC_READ_DEBOUNCE_MS = 250;

/** The fallback read while a panel shows the topic: a board event that never arrived (a feed that dropped) must not leave the page stale for good. */
export const TOPIC_READ_REFRESH_MS = 30_000;

const READING: TopicTreeState = { kind: 'reading' };

class SharedTopicRead {
  state: TopicTreeState = READING;
  private readonly listeners = new Set<() => void>();
  private readonly off: () => void;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly fallback: ReturnType<typeof setInterval>;
  private readonly again = (): void => this.later();
  private turn = 0;

  constructor(
    private readonly runtime: BoardRuntime,
    private readonly ask: string,
    private readonly onEmpty: () => void,
  ) {
    // `board.changed` itself drives the read: the store publishes only for a view or task it watches, and this page watches none.
    this.off = runtime.onChanged(this.again);
    this.fallback = setInterval(this.again, TOPIC_READ_REFRESH_MS);
    globalThis.addEventListener?.('focus', this.again);
    this.read();
  }

  join(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size > 0) return;
      this.turn += 1;
      if (this.timer !== null) clearTimeout(this.timer);
      this.off();
      clearInterval(this.fallback);
      globalThis.removeEventListener?.('focus', this.again);
      this.onEmpty();
    };
  }

  private later(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.read();
    }, TOPIC_READ_DEBOUNCE_MS);
  }

  private read(): void {
    this.turn += 1;
    const turn = this.turn;
    const settle = (state: TopicTreeState): void => {
      if (turn !== this.turn) return;
      this.state = state;
      for (const listener of this.listeners) listener();
    };
    fetchTopicTree(this.runtime.client, this.ask).then(
      read => settle({ kind: 'ready', read }),
      () => settle({ kind: 'failed' }),
    );
  }
}

const READS = new WeakMap<BoardRuntime, Map<string, SharedTopicRead>>();

const entryOf = (runtime: BoardRuntime, ask: string): SharedTopicRead => {
  let byAsk = READS.get(runtime);
  if (byAsk === undefined) {
    byAsk = new Map();
    READS.set(runtime, byAsk);
  }
  const known = byAsk.get(ask);
  if (known !== undefined) return known;
  const table = byAsk;
  const made = new SharedTopicRead(runtime, ask, () => table.delete(ask));
  table.set(ask, made);
  return made;
};

/** Joins the topic's one read: `listener` is told on every change; the returned function leaves it. */
export const joinTopicRead = (runtime: BoardRuntime, ask: string, listener: () => void): (() => void) =>
  entryOf(runtime, ask).join(listener);

/** What the topic's read says now (reading before the first answer). */
export const topicReadState = (runtime: BoardRuntime, ask: string): TopicTreeState =>
  READS.get(runtime)?.get(ask)?.state ?? READING;
