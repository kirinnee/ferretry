/**
 * What every part of the topics service shares: the dependencies and the two guards against writing twice. `creates` (the
 * one queue each ferret's creates wait in) and `receipts` (what a request id already answered) are made ONCE, by the service's
 * constructor, and handed on as these same two objects: a copy would be a second guard that the first knows nothing of.
 */
import type { AskId, InMemoryReceipts, TopicActivitySource, WatchActivitySource } from '../../../contract/v2/index.ts';
import type { AsksService } from '../service.ts';
import type { AsksStorePort } from '../store/ports.ts';
import type { KeyedQueue } from '../keyed-queue.ts';

export interface TopicsServiceDeps {
  readonly store: AsksStorePort;
  /**
   * The one asks service: answers, snoozes and the per-ask reads are ITS (exactly once, the raiser's `apply`, the feed), and so is the
   * one queue each ask's acts wait in, which a whole write of an agenda waits in too.
   */
  readonly asks: Pick<AsksService, 'answerAgenda' | 'snoozeAgenda' | 'exclusive' | 'find' | 'patch' | 'document'>;
  readonly clock: { now(): string };
  readonly publish: { changed(payload: { readonly ask: AskId }): void };
  /** What still runs on a topic, from each owner (`topic.activity`); a key nobody provides is `'unavailable'`. */
  readonly activity: {
    (key: 'board'): TopicActivitySource | 'unavailable';
    (key: 'loops'): WatchActivitySource | 'unavailable';
  };
  /**
   * Whether the Topics plugin is on, asked at EACH call (a failed plugin counts as off). Absent means on, as before the plugin existed.
   * The one fact the writes read: with topics off an item is written with its own id as topic, nothing is archived, no topic is woken.
   */
  readonly topicsLive?: () => boolean;
}

export interface TopicsContext {
  readonly deps: TopicsServiceDeps;
  readonly creates: KeyedQueue;
  readonly receipts: InMemoryReceipts<unknown>;
}

/** The arguments of a part of the service after its context: what the service's own method takes. */
export type Rest<Part> = Part extends (ctx: TopicsContext, ...rest: infer Args) => unknown ? Args : never;
