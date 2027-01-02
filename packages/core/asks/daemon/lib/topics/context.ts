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
  readonly asks: Pick<
    AsksService,
    | 'answerAgenda'
    | 'addWords'
    | 'replyText'
    | 'snoozeAgenda'
    | 'exclusive'
    | 'find'
    | 'patch'
    | 'document'
    | 'closeIfRevision'
  > &
    Partial<Pick<AsksService, 'wordsWith' | 'lateAnswer'>>;
  readonly clock: { now(): string };
  readonly publish: { changed(payload: { readonly ask: AskId }): void };
  /** What still runs on a topic, from each owner (`topic.activity`); a key nobody provides is `'unavailable'`. */
  readonly activity: {
    (key: 'board'): TopicActivitySource | 'unavailable';
    (key: 'loops'): WatchActivitySource | 'unavailable';
  };
  /**
   * Whether the Topics plugin is on, asked at EACH call (a failed plugin counts as off). ABSENT MEANS ON, as before the plugin existed:
   * so `topicsLive?.()` is `undefined` there, and `undefined` is NOT off. Ask {@link topicsOff}, never `!topicsLive?.()`.
   * While off: an item written with no topic takes its own id as topic, nothing is archived and the reconcile job stops. An item written
   * onto a topic still opens that topic again (`wakeTopic`, the last statement of its transaction) and `touch` stays on, so a topic never
   * comes back archived with an open item on it.
   */
  readonly topicsLive?: () => boolean;
  /** Whether a ferret was started by another (its question rests on its lead, never the owner: {@link markOf}). ABSENT: nobody is a helper. */
  /** Every known secret value replaced by its marker, for text that leaves in a list (the same masking Find applies). ABSENT: nothing to mask. */
  readonly mask?: (texts: readonly string[]) => Promise<readonly string[]>;
  readonly isHelper?: (ferret: string) => Promise<boolean>;
  /** Whether a ferret started another, itself or through one it started: whose Requests its item may show. ABSENT: only its own. */
  readonly isLeadOf?: (lead: string, ferret: string) => Promise<boolean>;
  /** The call name a sentence says a ferret by, never its id; none (Ferrets off, no name): the sentence says "a ferret". */
  /** What the tidy-up rules read of a ferret: ended for good (read from the record, never from a missing answer), its project, who started it. */
  readonly ferretFacts?: (ferret: string) => Promise<
    | {
        readonly ended: boolean;
        /** Since when it is stopped; none while it runs, sleeps or restarts. */
        readonly stoppedAt?: string;
        readonly project?: string;
        readonly parent?: string;
        readonly warden?: true;
        /** A person's own ferret (`interactive`) or one that works on its own; not said: automatic. */
        readonly mode?: 'auto' | 'interactive';
      }
    | undefined
  >;
  readonly nameOf?: (ferret: string) => Promise<string | undefined>;
  /** The project a ferret works in; none: unknown, or in no project. A join across two leads needs both known and the same. */
  readonly projectOf?: (ferret: string) => Promise<string | undefined>;
  /**
   * One quiet line to a ferret, typed at its next turn: HELD, so it starts nobody and wakes nobody (a stopped ferret reads it when it runs).
   * `sendId` makes a repeat the same message. ABSENT: nothing is told. A failure to tell never undoes what the owner did.
   */
  readonly tell?: (ferret: string, text: string, sendId: string) => Promise<void>;
}

export interface TopicsContext {
  readonly deps: TopicsServiceDeps;
  readonly creates: KeyedQueue;
  readonly receipts: InMemoryReceipts<unknown>;
}

/** The one test for "topics are off": ONLY an answer of `false`. No answer (absent) is on. Every part asks this, never `!topicsLive?.()`. */
export const topicsOff = (ctx: TopicsContext): boolean => ctx.deps.topicsLive?.() === false;

/** The arguments of a part of the service after its context: what the service's own method takes. */
export type Rest<Part> = Part extends (ctx: TopicsContext, ...rest: infer Args) => unknown ? Args : never;
