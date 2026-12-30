/** The reads that still live beside the conversation log: session, send ledger and queue. */
import type { ChatSession } from './chat-session.ts';
import { isDeletedFerret, isNoSuchFerret } from './follow-ferret.ts';
import type { QueuedMessage } from '@ferretry/core-mailbox/contract';
import { type FeedLiveness, restGate } from '@ferretry/app';
import { isGrantRefusal } from '@ferretry/kernel/manifest';

interface HeldCompanions {
  readonly savedAt: number;
  readonly sends?: readonly unknown[];
  readonly queue?: readonly QueuedMessage[];
}

export interface ChatCompanionControl {
  readonly initial: Promise<void>;
  readonly refresh: (afterCurrent?: boolean) => Promise<void>;
  readonly nudge: () => void;
  readonly watchQueue: () => () => void;
  readonly acted: () => void;
  readonly stop: () => void;
}
interface CompanionInput {
  readonly api: ChatCompanionApi;
  readonly ferretId: string;
  readonly environment: ChatCompanionEnvironment;
  /** The daemon's event feed: while it is live and the ferret rests, the 3 s beat reads once a minute. Absent: never relaxed. */
  readonly feed?: FeedLiveness & { readonly subscribeLive: (listener: (live: boolean) => void) => () => void };
  readonly onSession: (session: ChatSession) => void;
  readonly onSends?: (rows: readonly unknown[]) => void;
  readonly onSendsFailed?: (reason: string) => void;
  readonly onQueue?: (rows: readonly QueuedMessage[]) => void;
  readonly onError: (message: string | null) => void;
  /** The machine answered that it has no such ferret. */
  readonly onNoSuchFerret?: () => void;
  /** The machine answered that this ferret was deleted: said once, and nothing is asked again, for it never comes back. */
  readonly onDeleted?: () => void;
  readonly quiet?: (reason: unknown) => boolean;
  readonly onHeld?: (held: HeldCompanions) => void;
  readonly onHeldDropped?: (drawn: { readonly sends: boolean; readonly queue: boolean }) => void;
}

const message = (reason: unknown): string => (reason instanceof Error ? reason.message : String(reason));

export function startChatCompanions(input: CompanionInput): ChatCompanionControl {
  const env = input.environment;
  let stopped = false;
  let pending: Promise<void> | undefined;
  let settle: unknown;
  let watchers = 0;
  let queueAt: number | undefined;
  let failures = 0;
  let retryAt = 0;
  let liveSends = false;
  let liveQueue = false;
  let refused = false;
  let heldSends = false;
  let heldQueue = false;
  const rest = restGate(env.now === undefined ? undefined : input.feed, env.now);
  /** The ferret starts or works, or was not read: its page keeps the short beat however quiet the feed is. */
  let busy = true;
  const read = (afterCurrent: boolean, withQueue: boolean): Promise<void> => {
    if (stopped || !env.visible()) return Promise.resolve();
    if (pending !== undefined) return afterCurrent ? pending.then(() => read(false, withQueue)) : pending;
    pending = Promise.allSettled([
      input.api.get(input.ferretId),
      input.api.sends?.(input.ferretId) ?? Promise.resolve(undefined),
      withQueue ? (input.api.queue?.(input.ferretId) ?? Promise.resolve(undefined)) : Promise.resolve(undefined),
    ])
      .then(([session, sends, queue]) => {
        if (stopped) return;
        if (sends.status === 'fulfilled' && sends.value !== undefined) {
          liveSends = true;
          input.onSends?.(sends.value);
        } else if (sends.status === 'rejected') input.onSendsFailed?.(message(sends.reason));
        if (queue.status === 'fulfilled' && queue.value !== undefined) {
          input.onQueue?.(queue.value);
          liveQueue = true;
          queueAt = env.now?.();
          failures = 0;
        } else if (queue.status === 'rejected') {
          failures += 1;
          retryAt = (env.now?.() ?? 0) + Math.min(3_000 * 2 ** (failures - 1), 30_000);
        }
        if (
          !refused &&
          [session, sends, queue].some(answer => answer.status === 'rejected' && isGrantRefusal(answer.reason))
        ) {
          refused = true;
          input.onHeldDropped?.({ sends: heldSends && !liveSends, queue: heldQueue && !liveQueue });
        }
        const working = session.status === 'fulfilled' && session.value.state?.turnState === 'working';
        busy = working || session.status !== 'fulfilled' || session.value.state?.status === 'starting';
        // Another computer's news reaches this daemon by its own road, which no event here is known to follow.
        busy ||= session.status === 'fulfilled' && session.value.elsewhere === true;
        rest.answered([session, sends, queue].every(answer => answer.status === 'fulfilled'));
        if (session.status === 'fulfilled') {
          if (session.value.config.id === input.ferretId) {
            input.onSession(session.value);
            input.onError(null);
          } else input.onError('Session: daemon returned another session');
        } else if (isDeletedFerret(session.reason) && input.onDeleted !== undefined) {
          stop();
          input.onError(null);
          input.onDeleted();
        } else {
          if (isNoSuchFerret(session.reason)) input.onNoSuchFerret?.();
          if (input.quiet?.(session.reason) !== true) input.onError(`Session: ${message(session.reason)}`);
        }
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  };
  const refresh = (afterCurrent = false): Promise<void> => {
    rest.stir();
    return read(afterCurrent, true);
  };
  const nudge = (): void => {
    rest.stir();
    if (stopped || settle !== undefined) return;
    if (env.setTimeout === undefined) {
      void refresh(true);
      return;
    }
    settle = env.setTimeout(() => {
      settle = undefined;
      void refresh(true);
    }, 150);
  };
  const tick = (): void => {
    if (!busy && watchers === 0 && failures === 0 && !rest.due()) return;
    const now = env.now?.();
    const withQueue =
      watchers > 0 ||
      (failures > 0
        ? now === undefined || now >= retryAt
        : now !== undefined && (queueAt === undefined || now - queueAt >= 30_000));
    void read(false, withQueue);
  };
  const interval = env.setInterval(tick, 3_000);
  const visibility = env.onVisibility(() => void refresh());
  // A feed that was away does not repeat what it missed, so its return is read for once.
  const recovered = input.feed?.subscribeLive(live => {
    if (live) nudge();
  });
  function stop(): void {
    stopped = true;
    env.clearInterval(interval);
    if (settle !== undefined) env.clearTimeout?.(settle);
    visibility();
    recovered?.();
  }
  void input.api
    .held?.(input.ferretId)
    .then(held => {
      if (held === undefined || stopped || refused) return;
      heldSends = held.sends !== undefined && !liveSends;
      heldQueue = held.queue !== undefined && !liveQueue;
      input.onHeld?.({
        savedAt: held.savedAt,
        ...(heldSends ? { sends: held.sends! } : {}),
        ...(heldQueue ? { queue: held.queue! } : {}),
      });
    })
    .catch(() => undefined);
  return {
    initial: refresh(),
    refresh,
    nudge,
    // A send/answer starts a fresh companion read; log rows arrive independently on Device Sync.
    acted: () => {
      void refresh(true);
    },
    watchQueue: () => {
      watchers += 1;
      void refresh();
      let released = false;
      return () => {
        if (!released) {
          released = true;
          watchers -= 1;
        }
      };
    },
    stop,
  };
}

export interface ChatCompanionEnvironment {
  readonly visible: () => boolean;
  readonly setInterval: (callback: () => void, milliseconds: number) => unknown;
  readonly clearInterval: (handle: unknown) => void;
  readonly onVisibility: (callback: () => void) => () => void;
  /** The clock a relaxed poll measures its spacing on. Absent: the poll is never relaxed. */
  readonly now?: () => number;
  /** For {@link ChatCompanionControl.nudge}'s settle window. Absent: a nudge reads at once. */
  readonly setTimeout?: (callback: () => void, milliseconds: number) => unknown;
  readonly clearTimeout?: (handle: unknown) => void;
}

export interface ChatCompanionApi {
  readonly get: (id: string) => Promise<ChatSession>;
  readonly sends?: (id: string) => Promise<readonly unknown[]>;
  readonly queue?: (id: string) => Promise<readonly QueuedMessage[]>;
  readonly held?: (id: string) => Promise<HeldCompanions | undefined>;
}
