/** The reads that still live beside the conversation log: session, send ledger and queue. */
import type { ChatSession } from './chat-session.ts';
import { isDeletedFerret, isNoSuchFerret } from './follow-ferret.ts';
import type { QueuedMessage } from '@ferretry/core-mailbox/contract';
import { isGrantRefusal } from '@ferretry/kernel/manifest';

/** How long after anything moved the ferret is still asked on every beat: what a wake-up tells may be written a moment later. */
const REST_AFTER_MS = 15_000;
/** How often a ferret at rest is asked. */
const REST_MS = 15_000;
/** A quiet stream speaks every 30 seconds; one that is open and has been silent for longer vouches for nothing. */
const HEARD_MS = 35_000;

/** The ferret stands on something a person can press: it may be answered elsewhere, and its buttons may not outlive it. */
const standsOnSomething = ({ state }: ChatSession): boolean =>
  state?.turnState === 'needs-input' || state?.permissionRequest !== undefined || state?.harnessDialog !== undefined;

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
  /** The ferret's own stream spoke: while it does, every change of the ferret is told, and a ferret at rest is asked less often. */
  readonly heard: () => void;
  /** That stream is gone: the ferret is asked on every beat again. */
  readonly lost: () => void;
  /** A line of the ferret's own journal: a chat at rest reads at once, and one that is not reads on its next beat, as ever. */
  readonly told: () => void;
  /** Something the page still waits for: the beats stay quick for a while, and nothing is asked now. */
  readonly stir: () => void;
  readonly stop: () => void;
}
interface CompanionInput {
  readonly api: ChatCompanionApi;
  readonly ferretId: string;
  readonly environment: ChatCompanionEnvironment;
  readonly onSession: (session: ChatSession) => void;
  readonly onSends?: (rows: readonly unknown[]) => void;
  readonly onSendsFailed?: (reason: string) => void;
  readonly onQueue?: (rows: readonly QueuedMessage[]) => void;
  /** Whether the page shows a question of the ferret now: while it does, the ferret is asked on every beat. */
  readonly questionShown?: () => boolean;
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
  let movedAt = env.now?.();
  let sessionAt: number | undefined;
  let heardAt: number | undefined;
  let pendingAsksFerret = false;
  const stir = (): void => {
    movedAt = env.now?.();
  };
  const read = (afterCurrent: boolean, withQueue: boolean, withSession = true): Promise<void> => {
    if (stopped || !env.visible()) return Promise.resolve();
    if (pending !== undefined)
      return afterCurrent || (withSession && !pendingAsksFerret)
        ? pending.then(() => read(false, withQueue, withSession))
        : pending;
    pendingAsksFerret = withSession;
    if (withSession) sessionAt = env.now?.();
    pending = Promise.allSettled([
      withSession ? input.api.get(input.ferretId) : Promise.resolve(undefined),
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
        if (
          session.status === 'rejected' ||
          (session.value !== undefined && (session.value.promptUnread === true || standsOnSomething(session.value)))
        )
          stir();
        if (session.status === 'fulfilled') {
          if (session.value === undefined) return;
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
    stir();
    return read(afterCurrent, true);
  };
  const nudge = (): void => {
    stir();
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
    const now = env.now?.();
    const withQueue =
      watchers > 0 ||
      (failures > 0
        ? now === undefined || now >= retryAt
        : now !== undefined && (queueAt === undefined || now - queueAt >= 30_000));
    void read(false, withQueue, !atRest(now));
  };
  /** Nothing moved for a while, and a stream that is still heard would have told. */
  const still = (now: number | undefined): now is number =>
    now !== undefined &&
    input.questionShown?.() !== true &&
    heardAt !== undefined &&
    now - heardAt < HEARD_MS &&
    movedAt !== undefined &&
    now - movedAt >= REST_AFTER_MS;
  /** It is still, and the last answer is young. */
  const atRest = (now: number | undefined): boolean =>
    still(now) && sessionAt !== undefined && now - sessionAt < REST_MS;
  const interval = env.setInterval(tick, 3_000);
  const visibility = env.onVisibility(() => void refresh());
  function stop(): void {
    stopped = true;
    env.clearInterval(interval);
    if (settle !== undefined) env.clearTimeout?.(settle);
    visibility();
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
    heard: () => {
      heardAt = env.now?.();
    },
    lost: () => {
      heardAt = undefined;
    },
    told: () => {
      if (still(env.now?.())) nudge();
      else stir();
    },
    stir,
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
