import { KERNEL_REFUSALS } from '@ferretry/kernel/contract';
import {
  DaemonCallError,
  DEVICE_REFUSED_CODE,
  type SocketListeners,
  type TransportSocket,
} from '../client/transport.ts';

/** What the keeper dials with: the session transport's `socket` (any object that opens a stream by path). */
export interface SyncTransport {
  socket(path: string, listeners: SocketListeners): TransportSocket;
}

/** The two clocks the keeper reads: a one-shot timer that can be cancelled. */
export interface TimerPort {
  after(ms: number, run: () => void): () => void;
}

/** The ways a sleeping tab comes back: `visibilitychange` to visible and `online`. Returns the cancel. */
export interface WakePort {
  onWake(listener: () => void): () => void;
}

export const SYNC_PATH = '/v1/sync';
/** The first retry waits this long; each next one doubles, to {@link RETRY_CAP_MS} (the carriers' own 15 s cap). */
const RETRY_BASE_MS = 1000;
export const RETRY_CAP_MS = 15_000;
/** After a wake, a link that has said nothing for this long is not trusted and is dialled again. */
export const WAKE_PROBE_MS = 5000;

/** Close codes that mean "this daemon will not have you": never retried by the clock, only by a person or a wake. */
const REFUSALS: ReadonlySet<number> = new Set([1008, 4401, 4403]);

/** `locked`: the machine wants its unlock (a structured `401 unlock_required` on the stream): no clock redials it. */
export type LinkState = 'stopped' | 'connecting' | 'open' | 'waiting' | 'refused' | 'locked';

export interface LinkKeeperDeps {
  readonly transport: SyncTransport;
  readonly timers: TimerPort;
  readonly wake: WakePort;
  /** 0 ≤ n < 1: spreads reconnects so a daemon back from a restart is not hit by every device in the same second. */
  readonly random: () => number;
  /** The stream opened: say what is wanted (the store sends its subscribe). */
  readonly onOpen: () => void;
  /**
   * Anything arrived; the keeper has already counted it as proof the link is alive. Answers whether the frame was one it
   * could read: only a readable frame ends the backoff (a daemon that keeps sending what this page cannot read is waited
   * on longer each time, never redialled in a loop).
   */
  readonly onFrame: (frame: string | Uint8Array) => boolean;
  /**
   * Whether a stream's structured refusal means "this machine wants its unlock first" (the shell's passkey handler reads
   * it: this module parses no code). Such a link is not retried by the clock, since every retry would be refused the same
   * way until a person unlocks: only a wake or a person's retry dials again.
   */
  readonly isUnlockRefusal?: (refusal: { readonly status: number; readonly body: unknown }) => boolean;
  /** The link is down, and why (a sentence for a person). */
  readonly onDown: (reason: string, refused: boolean) => void;
  /**
   * After a wake on an open link: ask the daemon something it must answer (the store re-subscribes everything it
   * holds, and every object answers `sync-idle`). Returns whether anything was asked; nothing asked means nothing to
   * prove, so no probe deadline is armed.
   */
  readonly probe: () => boolean;
}

/** The delay before retry number `attempt` (0 first): doubling to the cap, then spread over half of itself. */
export function retryDelay(attempt: number, random: () => number): number {
  const base = Math.min(RETRY_CAP_MS, RETRY_BASE_MS * 2 ** Math.min(attempt, 10));
  return Math.round(base * (0.5 + random() * 0.5));
}

/**
 * THE CONNECTION RULES (§14 for the device; the plan's client rules), in one place:
 *
 * 1. ONE RETRY OWNER. Only the keeper dials. A dial in flight or a retry already armed makes {@link connect} a no-op,
 *    so no screen, hook or wake handler can start a second loop.
 * 2. CHECK ON WAKE. A tab that was asleep (`visibilitychange`, `online`) cannot tell a dead link from a quiet one. If a
 *    retry is waiting it is dialled now and the delay starts over; if the link is open the store asks it something
 *    ({@link LinkKeeperDeps.probe}) and a link that does not answer within {@link WAKE_PROBE_MS} is dropped and dialled.
 * 3. The resume point and the cache are the store's: the keeper only says "open" and the store subscribes from what it holds.
 * 4. A MACHINE THAT WANTS ITS UNLOCK IS WAITED ON, NOT REDIALLED: a structured `unlock_required` refusal puts the link in
 *    `locked`, with no timer; a wake or a person's retry dials again.
 * 5. NOTHING IS REPLAYED. The keeper sends only what it is handed while open; a frame handed to a link that is down is
 *    dropped, never queued for the next one.
 */
export class LinkKeeper {
  #state: LinkState = 'stopped';
  #socket: TransportSocket | undefined;
  #generation = 0;
  #attempt = 0;
  #cancelRetry: (() => void) | undefined;
  #cancelProbe: (() => void) | undefined;
  #cancelWake: (() => void) | undefined;

  constructor(private readonly deps: LinkKeeperDeps) {}

  get state(): LinkState {
    return this.#state;
  }

  /** Begin keeping the link: dial now, and watch for wakes. Starting twice is starting once. */
  start(): void {
    if (this.#state !== 'stopped') return;
    // Started anew, the waits of before are nobody's: a dial that fails is tried again soon.
    this.#attempt = 0;
    this.#cancelWake = this.deps.wake.onWake(() => this.#woke());
    this.#dial();
  }

  /** Leave on purpose: no retry, no wake handler, a normal close to the daemon. */
  stop(): void {
    if (this.#state === 'stopped') return;
    this.#cancelWake?.();
    this.#cancelWake = undefined;
    this.#teardown();
    this.#state = 'stopped';
  }

  /** A person asked to try again (after a refusal or an unlock). Same single owner: a no-op while dialling or waiting. */
  connect(): void {
    if (this.#state === 'refused' || this.#state === 'locked') this.#dial();
  }

  /** Hand one frame to an open link. `false` means the link is not open and the frame was dropped. */
  send(text: string): boolean {
    if (this.#state !== 'open' || this.#socket === undefined) return false;
    const generation = this.#generation;
    try {
      this.#socket.send(text);
      return generation === this.#generation;
    } catch (error) {
      if (generation === this.#generation) this.#failed(error);
      return false;
    }
  }

  /**
   * The daemon sent what this page cannot read, so the two ends no longer speak the same thing: the link is treated as lost
   * and dialled again on the backoff (never at once, never in a loop). What the store holds stays, as stale.
   */
  fail(reason: string): void {
    if (this.#state === 'open') this.#lost(reason, false);
  }

  #woke(): void {
    if (this.#state === 'waiting' || this.#state === 'refused' || this.#state === 'locked') {
      this.#attempt = 0;
      this.#cancelRetry?.();
      this.#cancelRetry = undefined;
      this.#dial();
      return;
    }
    if (this.#state !== 'open' || this.#cancelProbe !== undefined) return;
    if (!this.deps.probe()) return;
    const generation = this.#generation;
    this.#cancelProbe = this.deps.timers.after(WAKE_PROBE_MS, () => {
      this.#cancelProbe = undefined;
      if (generation === this.#generation) this.#lost('the link did not answer after waking', false);
    });
  }

  #dial(): void {
    this.#teardown();
    this.#state = 'connecting';
    const generation = ++this.#generation;
    const current = (): boolean => generation === this.#generation;
    let openedEarly = false;
    const opened = (): void => {
      this.#state = 'open';
      this.deps.onOpen();
    };
    const listeners: SocketListeners = {
      onOpen: () => {
        if (!current()) return;
        // A constructor may call back before returning its handle. Subscribing must wait until send can use it.
        if (this.#socket === undefined) openedEarly = true;
        else opened();
      },
      onFrame: frame => {
        if (!current()) return;
        this.#cancelProbe?.();
        this.#cancelProbe = undefined;
        if (this.deps.onFrame(frame)) this.#attempt = 0;
      },
      onClose: (reason, code, refusal) => {
        if (!current()) return;
        this.#closed(reason, code, refusal);
      },
    };
    try {
      const socket = this.deps.transport.socket(SYNC_PATH, listeners);
      if (!current()) {
        try {
          socket.close(1000, 'leaving');
        } catch {
          /* An already lost handle has no state left to change. */
        }
        return;
      }
      this.#socket = socket;
      if (openedEarly) opened();
    } catch (error) {
      if (current()) this.#failed(error);
    }
  }

  #failed(error: unknown): void {
    if (error instanceof DaemonCallError) {
      const code =
        error.code === DEVICE_REFUSED_CODE || error.code === KERNEL_REFUSALS.pluginPaused.code ? 1008 : undefined;
      this.#closed(error.message, code, { status: error.status, body: error.body });
    } else {
      this.#lost(error instanceof Error ? error.message : 'the sync socket is unavailable', false);
    }
  }

  #closed(reason: string, code?: number, refusal?: { readonly status: number; readonly body: unknown }): void {
    if (refusal !== undefined && this.deps.isUnlockRefusal?.(refusal) === true) {
      this.#teardown();
      this.#state = 'locked';
      this.deps.onDown(reason, true);
      return;
    }
    this.#lost(
      reason,
      (code !== undefined && REFUSALS.has(code)) || (refusal !== undefined && [403, 404, 405].includes(refusal.status)),
    );
  }

  /** The link is gone (closed under us, silent after a wake, or refused): tell the store once, then wait or stop trying. */
  #lost(reason: string, refused: boolean): void {
    this.#teardown();
    this.#state = refused ? 'refused' : 'waiting';
    this.deps.onDown(reason, refused);
    if (this.#state !== 'waiting') return;
    const delay = retryDelay(this.#attempt, this.deps.random);
    this.#attempt += 1;
    this.#cancelRetry = this.deps.timers.after(delay, () => {
      this.#cancelRetry = undefined;
      this.#dial();
    });
  }

  /** End whatever is live, so a late callback from it is ignored (its generation is no longer current). */
  #teardown(): void {
    this.#generation += 1;
    this.#cancelRetry?.();
    this.#cancelRetry = undefined;
    this.#cancelProbe?.();
    this.#cancelProbe = undefined;
    const socket = this.#socket;
    this.#socket = undefined;
    try {
      socket?.close(1000, 'leaving');
    } catch {
      /* Teardown already invalidated every callback of this socket. */
    }
  }
}
