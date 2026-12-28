/**
 * ONE SESSION'S SOCKET, WALKED ACROSS CARRIERS AND KEPT ALIVE — today's `driveRelaySession` and the walk loop of
 * `DaemonCarrierRouter.#walk` (PWA `lib/relay-carrier.ts`), moved below the shell's sealed session.
 *
 * WHY THE WALK CAN LIVE AT THE SOCKET. The shell's session sends NOTHING until the carrier's first frame (the
 * rendezvous `ready`) arrives: the hello is sent in answer to it, and a heartbeat reply only answers a ping. So a leg
 * that closed, or said nothing within its deadline, has carried no byte of the session, and the next leg can be
 * dialled under the same session. The first frame BINDS the leg to the session (its handshake now runs there).
 *
 * A SESSION THE DAEMON NEVER ACCEPTED SENT NOTHING, so even a write may try the next carrier — today's
 * `RelayUnsentError` — but on a FRESH session, because the old one's handshake belongs to the old leg: a bound leg that
 * fails before the shell reports acceptance ends the session, and the shell asks `onward()` for the next leg's dial.
 * Only ACCEPTANCE makes the leg the winner; from then on a failure is the session's, never a reason to dial
 * elsewhere, because a request may already have left (today's "a write is not re-sent").
 *
 * A CARRIER THAT NEITHER ANSWERS NOR CLOSES IS A REFUSAL, NOT A WAIT: each leg has a deadline (4 s for a direct
 * address, whose packets a cellular network drops rather than refuses; the heartbeat grace for a relay), and it stays
 * armed until the session is accepted — a carrier that only ever answers heartbeats has opened nothing.
 *
 * ONCE COMMITTED, THIS SIDE CHECKS THE CARRIER IS ALIVE: a ping every {@link KEEPALIVE_INTERVAL_MS}, and a socket that
 * then hears nothing for the link's keepalive deadline is closed as a heartbeat timeout. ANY inbound message is life.
 * The deadline is {@link KEEPALIVE_DEADLINE_MS} on a link nobody has measured and grows with the median round trip this
 * socket has measured (`keepalive-timing.ts`, capped), so a slow link is not closed for being slow and a dead one is
 * still found. A deadline that fired late measured a frozen page, not the carrier, and is forgiven once.
 *
 * A LINK THAT SAYS IT IS FULL (`4429`, the pre-credential bound) IS DIALLED AGAIN on the same leg, after a jittered wait,
 * a few times before the walk treats the leg as failed: a slot frees within seconds, and that refusal is not a verdict.
 */
import {
  type CarrierDial,
  type CarrierSocketEvents,
  type CarrierWalkSocket,
  HEARTBEAT_GRACE_SECONDS,
  HEARTBEAT_REQUEST,
  HEARTBEAT_RESPONSE,
  RELAY_CLOSE_CODES,
  RELAY_PLACES_TAKEN,
} from '@ferretry/app';
import { RELAY_SESSION_CONCLUDED_CLOSE_CODE } from '@ferretry/kernel/wire';
import type { RelayCarrierSocket } from '../adapters/browser-relay-dial.ts';
import type { CarrierSessionEnd } from '../lib/carrier-drops.ts';
import { type ConnectionMethod, describeConnectionMethod, sameCarrier } from '../lib/connection.ts';
import { utf8Length } from '../lib/connection-stats.ts';
import { RELAY_KEEPALIVE_DEADLINE_MS, RELAY_KEEPALIVE_INTERVAL_MS } from '../../contract/index.ts';
import {
  BUSY_RETRIES_MAX,
  busyRetryDelayMs,
  keepaliveDeadlineMs,
  NO_HEARTBEAT,
  NO_SESSION,
  RTT_WINDOW,
} from '../lib/keepalive-timing.ts';
import { rendezvousRefusal } from '../lib/rendezvous-refusal.ts';

/** How long a DIRECT session may take to answer before the walk moves on to a rendezvous, on a link nobody has measured. */
export const DIRECT_SESSION_DEADLINE_MS = 4_000;
/** How often this side pings a live session: inside `heartbeatSeconds`, which §8 makes a ceiling. */
export const KEEPALIVE_INTERVAL_MS = RELAY_KEEPALIVE_INTERVAL_MS;
/** How long a ping may go unanswered before the socket is treated as dead, on a link nobody has measured. */
export const KEEPALIVE_DEADLINE_MS = RELAY_KEEPALIVE_DEADLINE_MS;
/** The shorter deadline a liveness check uses. */
export const LIVENESS_CHECK_DEADLINE_MS = 4_000;
/** How many unanswered pings are remembered for round-trip matching; the heartbeat deadline closes a silent socket long before. */
const PINGS_IN_FLIGHT_MAX = 8;
/** How late a heartbeat deadline may fire before the silence it measured is not believed. */
export const HEARTBEAT_LATE_TOLERANCE_MS = 2_000;
/** The relay leg's deadline: the full heartbeat grace, because it is the last resort. */
export const RELAY_SESSION_DEADLINE_MS = HEARTBEAT_GRACE_SECONDS * 1_000;

/** One carrier a session may cross: how to open its socket, and how long it may stay silent. */
export interface WalkLeg {
  readonly method: ConnectionMethod;
  readonly open: () => RelayCarrierSocket;
  readonly deadlineMs: number;
  /**
   * The leg this one is a second try of (the same address with a longer deadline). Its busy-link retries are the
   * ORIGINAL leg's budget, spent once across both deadlines, so spreading a leg never mints a fresh one.
   */
  readonly retryOf?: WalkLeg;
  /** It is given up after this long without a word; once it has heard one, only {@link deadlineMs} counts. */
  readonly silentMs?: number;
  /**
   * A look at a machine that is away: it can carry the session, but only this hears of it: when its socket opens (which the
   * machine counts, whoever closes it afterwards), and when it fails.
   */
  readonly quiet?: (opened: boolean) => void;
  /** The era it was last dialled in (`CarrierRouter.#era`). */
  readonly era?: () => number | undefined;
}

/**
 * One thing the walk may do next: try a leg, race two, or record a carrier passed over untried (and why).
 *
 * A RACE (§15) dials `lead` now and `follower` after `headStartMs` — at once when the lead fails first. The first
 * socket to deliver the carrier's first frame is the session's leg and the other is closed having been sent nothing.
 * The follower is resolved lazily so the lead never waits on what resolving it needs (the directory read).
 *
 * `look`: while its legs go on saying nothing, another way is tried beside them, first after `afterMs` and then every
 * `everyMs` until the race is over: `leg()` is a {@link WalkLeg.quiet} one, or `undefined` for not now. It wins like any leg.
 */
export type WalkStep =
  | { readonly kind: 'leg'; readonly leg: WalkLeg }
  | {
      readonly kind: 'race';
      readonly lead: WalkLeg;
      readonly follower: () => Promise<WalkLeg | undefined>;
      readonly headStartMs: number;
      /** The lead is all there is: it is a race only for the `look` beside it. */
      readonly alone?: true;
      readonly look?: {
        readonly method: ConnectionMethod;
        readonly afterMs: number;
        readonly everyMs: number;
        readonly leg: () => WalkLeg | undefined;
      };
    }
  | { readonly kind: 'untried'; readonly method: ConnectionMethod; readonly detail: string };

type RaceStep = Extract<WalkStep, { readonly kind: 'race' }>;

/** One dialled leg of a race: what the race can ask of it. */
interface Contender {
  readonly leg: WalkLeg;
  readonly dialledAt: number;
  /** Closes the socket if it is still dialling: nothing it carried reached the session, and no failure is recorded. */
  abort(): void;
  /** Whether the socket has opened. */
  opened(): boolean;
  /** Binds this leg to the session (a write before any frame). */
  carry(): void;
  /** Whether the leg has failed, been aborted or been bound. */
  over(): boolean;
}

/** The legs of one race still deciding which carries the session. */
interface Race {
  readonly contenders: Contender[];
  /** The leg whose first frame bound the session, once there is one. */
  bound: Contender | undefined;
  /** Given up for the way another session got in ({@link ScopedSocket.follow}): no leg of it is dialled any more. */
  passed: boolean;
  /** Ends the race now for `way`, whatever it waits for: nothing is booked, and its other carrier is owed a try. */
  pass(way: WalkLeg): void;
  /** Asked by a leg that has a frame: `true` if it is first, and the others have been closed. */
  won(contender: Contender): boolean;
  /** A stream the rendezvous refused for its session ceiling, said once the race has nothing left to try. */
  refusal: LegFailure | undefined;
  /**
   * Legs a full link (`4429`) refused during the race, with the failure each would be booked as. Nothing is booked yet:
   * once the race is over, a leg that nobody carried is dialled again on its own (its busy retries, exactly as a walk
   * with no race), and only one that cannot be, or that lost to a winner, is booked.
   */
  busy: Array<{ readonly leg: WalkLeg; readonly failure: LegFailure }>;
}

/** What one leg came to before the daemon accepted a session over it. */
export interface LegFailure {
  /** The era its leg was dialled in; absent where nothing was dialled. */
  readonly era?: number;
  readonly method: ConnectionMethod;
  readonly code: number;
  readonly reason: string;
  /** The socket opened (the carrier was reachable) before it failed. */
  readonly opened: boolean;
  /**
   * This side ran out its own acceptance deadline for the leg. Said by this side alone — never read off a close code,
   * which the carrier may also send and which a keyed session normalizes to 1006 — so a retry for a guessed deadline
   * can tell a leg that ran out its time from one the daemon or its link refused.
   */
  readonly acceptanceDeadline?: true;
}

/** What the walk reports, so the router can decide and the health model can keep score. */
export interface WalkObserver {
  /** A socket starts on this walk, including a replacement after an unsent session ended. */
  started?(): void;
  /** A leg was passed over untried. */
  untried(method: ConnectionMethod, detail: string): void;
  /** A leg dialled in a race lost it (another carrier's first frame came first): slower, not failed. */
  outraced?(method: ConnectionMethod, detail: string): void;
  /** A leg failed before the daemon accepted a session over it; the walk tries the next. */
  failed(failure: LegFailure): void;
  /** The accepted carrier. Its callback runs once when this session ends, keeping the router's live set current. */
  committed(method: ConnectionMethod): (() => void) | undefined;
  /** Every leg failed (or there were none): the session ends with this close. */
  exhausted(failures: readonly LegFailure[]): {
    readonly code: number;
    readonly reason: string;
    readonly identityReplaced?: true;
  };
  /** A link with no place left ended this stream for good (`4429`, its retries spent): no other leg was tried. */
  refused?(failure: LegFailure): void;
  /**
   * The session ended, however it did: after a commit, after exhaustion, or undecided (the shell closed it mid-walk, a
   * republish withdrew its socket, a refusal ended it). It runs once, last, so what waits on this walk's answer can go on.
   */
  ended?(): void;
  /** A request on an accepted session was lost because its carrier ended under this browser: it stopped carrying. */
  lost?(method: ConnectionMethod): void;
  /** An accepted session's carrier ended under this browser (not a close this side made). */
  dropped?(method: ConnectionMethod, end: CarrierSessionEnd): void;
  /**
   * The round trip of one answered ping, in ms: this side sent `fy-ping` and the matching `fy-pong` came back. A ping that
   * is never answered reports nothing here — that is a drop (`dropped`), not a long round trip.
   */
  rtt?(method: ConnectionMethod, ms: number): void;
  /** This side sent a `fy-ping` (answered or not): the count the "missed pings" share is taken against. */
  pinged?(method: ConnectionMethod): void;
  /** The session carried `bytes` in or out on this carrier: what the live throughput figure is counted from. */
  carried?(method: ConnectionMethod, direction: 'in' | 'out', bytes: number): void;
  /** The last round trip known to this machine, in ms: what a session's keepalive assumes before it has measured one. */
  knownRtt?(): number | undefined;
  /**
   * How long the daemon took to accept this session, from its leg's dial, in ms: several round trips of THIS link, so
   * never less than one. Not a round trip itself, and never reported as one (`rtt`).
   */
  handshake?(method: ConnectionMethod, ms: number): void;
}

export interface CarrierSocketDependencies {
  readonly after: (delayMs: number, run: () => void) => void;
  readonly now: () => number;
  /**
   * A clock that only moves forward, for what the heartbeat measures (when a deadline falls due, how late its timer ran,
   * how long a ping took): a wall clock set back while a ping is out would stretch a close past its cap. Absent: `now`.
   */
  readonly monotonic?: () => number;
  /** A number in [0, 1) for the jitter of a retry; absent: `Math.random`. */
  readonly random?: () => number;
}

/** A cancellable one-shot over a timer that cannot be cancelled. */
const once = (deps: CarrierSocketDependencies, delayMs: number, run: () => void): (() => void) => {
  let live = true;
  deps.after(delayMs, () => {
    if (!live) return;
    live = false;
    run();
  });
  return () => {
    live = false;
  };
};

/**
 * Where a walk belongs: the router's entry for one pairing, under one preference and one published set (today's
 * `#assertCurrent(entry)`). A stale scope dials nothing more and decides nothing more; the router closes the sockets
 * it tracks, saying why — all of them for an unpair, a re-pair or a new preference, and for a republish only those
 * on a carrier the new set no longer names.
 */
export interface WalkScope {
  /** Why this walk no longer describes the pairing's current entry, or `undefined` while it still does. */
  stale(): string | undefined;
  /**
   * Why this walk's sessions may no longer be counted: the pairing was unpaired, re-paired or given a new preference —
   * NOT a republish. A session accepted after a republish, on a carrier the new set still names, is still the pairing's.
   */
  pairingEnded(): string | undefined;
  /** Registers one live session socket so the router can close it; answers the deregistration. */
  track(socket: ScopedSocket): () => void;
}

/** What the router can see of, and do to, a live session socket. */
export interface ScopedSocket {
  /** The carrier this session is dialling or bound to, or `undefined` before its first leg. */
  carrier(): ConnectionMethod | undefined;
  /** Close the session, saying why: it may not go on crossing this carrier for this pairing. */
  cancel(reason: string): void;
  /**
   * An absence is over, and `leg` is the way another session got in: this one's next step, whatever it waits for. Legs that
   * have heard nothing are closed; one that has heard a word goes on, and `leg` is what follows if it fails.
   */
  follow(leg: WalkLeg): void;
  /** Prove the carrier is alive within {@link LIVENESS_CHECK_DEADLINE_MS}, or end; a session the daemon has not accepted says nothing. */
  checkLiveness(): void;
  /** Ping now rather than at the next beat, with the time every ping of this session has: a slow link is not a dead one. */
  askForLife(): void;
  /** Tells the session's owner that the page has moved to a better way ({@link CarrierSocketEvents.onMove}). */
  move(): void;
}

const UNSCOPED: WalkScope = { stale: () => undefined, pairingEnded: () => undefined, track: () => () => undefined };

/**
 * One walk over `steps`, shared by every fresh session its unsent failures open: a leg tried by one session is never
 * dialled again by the next, and the failures accumulate across them so the exhausted close describes the whole walk.
 */
class Walk {
  readonly failures: LegFailure[] = [];
  #iterator: AsyncIterator<WalkStep> | undefined;
  #finished = false;
  /** The leg a full link refused, to be dialled again (after its wait) before the walk goes on. */
  #again: { readonly leg: WalkLeg; readonly waitMs: number } | undefined;
  /** How many times each leg has been dialled again because its link was full. */
  readonly #busyRetries = new Map<WalkLeg, number>();
  /** Legs a race closed (or never dialled) that the walk owes a try before it goes on: the winner may yet fail unsent. */
  readonly #owed: Array<() => Promise<WalkLeg | undefined>> = [];
  /** The step being waited for: kept while the walk is diverted, and taken when that way fails. */
  #coming: Promise<{ readonly step: WalkStep | undefined }> | undefined;
  #diverted: WalkLeg | undefined;
  /** The way a walk was diverted to while a step was being waited for: that step may well be the same way. */
  #beside: ConnectionMethod | undefined;
  #wake: () => void = () => undefined;

  /** A leg the walk dials next, if the session that raced it ends unsent. */
  owe(leg: () => Promise<WalkLeg | undefined>): void {
    this.#owed.push(leg);
  }

  constructor(
    private readonly steps: (failures: readonly LegFailure[]) => AsyncIterable<WalkStep>,
    readonly observer: WalkObserver,
    readonly scope: WalkScope,
    private readonly deps: CarrierSocketDependencies,
  ) {}

  /** Asks for `leg` to be dialled again, after a jittered wait: `false` once its retries are spent (the leg has failed). */
  retryBusy(leg: WalkLeg): boolean {
    const budget = leg.retryOf ?? leg;
    const done = this.#busyRetries.get(budget) ?? 0;
    if (done >= BUSY_RETRIES_MAX || this.#finished) return false;
    this.#busyRetries.set(budget, done + 1);
    this.#again = { leg, waitMs: busyRetryDelayMs(done, (this.deps.random ?? Math.random)()) };
    return true;
  }

  /** Makes `leg` the next step, before anything the walk still has, also while it waits for a step now. */
  divert(leg: WalkLeg): void {
    this.#diverted = leg;
    this.#wake();
  }

  async next(): Promise<WalkStep | undefined> {
    for (;;) {
      const leg = this.#diverted;
      if (leg !== undefined) {
        this.#diverted = undefined;
        if (this.#coming !== undefined) this.#beside = leg.method;
        return { kind: 'leg', leg };
      }
      if (this.#finished) return undefined;
      if (this.#coming === undefined) {
        const coming = this.#step().then(step => ({ step }));
        // A diverted walk may never ask for this step again, and then its failure is nobody's.
        coming.catch(() => undefined);
        this.#coming = coming;
      }
      const diverted = new Promise<undefined>(resolve => {
        this.#wake = () => resolve(undefined);
      });
      const come = await Promise.race([this.#coming, diverted]);
      if (come === undefined || this.#diverted !== undefined) continue;
      this.#coming = undefined;
      const beside = this.#beside;
      this.#beside = undefined;
      const { step } = come;
      const only =
        step?.kind === 'leg' ? step.leg : step?.kind === 'race' && step.alone === true ? step.lead : undefined;
      // It waited for a race, and both told it the winner: that way has just failed, and is not dialled a second time.
      if (beside !== undefined && only !== undefined && sameCarrier(only.method, beside)) continue;
      return step;
    }
  }

  async #step(): Promise<WalkStep | undefined> {
    if (this.#finished) return undefined;
    const again = this.#again;
    if (again !== undefined) {
      this.#again = undefined;
      await new Promise<void>(resolve => this.deps.after(again.waitMs, resolve));
      return this.#finished ? undefined : { kind: 'leg', leg: again.leg };
    }
    const owed = this.#owed.shift();
    if (owed !== undefined) {
      const leg = await owed();
      if (this.#finished) return undefined;
      return leg === undefined ? await this.#step() : { kind: 'leg', leg };
    }
    this.#iterator ??= this.steps(this.failures)[Symbol.asyncIterator]();
    const result = await this.#iterator.next();
    if (result.done === true) {
      this.#finished = true;
      return undefined;
    }
    return result.value;
  }

  finish(): void {
    this.#finished = true;
  }

  finished(): boolean {
    return this.#finished && this.#diverted === undefined;
  }
}

/**
 * A {@link CarrierDial} that walks `steps` (pulled lazily, so a step may wait on the one directory read) until the
 * daemon ACCEPTS a session over a leg, then keeps that leg alive. A session that ended before acceptance hands the
 * shell the dial for a fresh session on the walk's next leg (`CarrierWalkSocket.onward`).
 */
export function walkingDial(
  deps: CarrierSocketDependencies,
  steps: (failures: readonly LegFailure[]) => AsyncIterable<WalkStep>,
  observer: WalkObserver,
  scope: WalkScope = UNSCOPED,
): CarrierDial {
  const walk = new Walk(steps, observer, scope, deps);
  return events => new WalkingSocket(deps, walk, events).adapted;
}

/**
 * Where one session stands on its walk:
 * - `walking` — no leg has carried a frame yet: a leg that fails sent nothing, and the next is dialled under this
 *   same session;
 * - `carrying` — a leg carried the session's first frame and the handshake is under way on it: the session is bound
 *   to it, and a failure now ends this session UNSENT (the daemon never accepted it) so the shell opens a fresh one
 *   on the next leg — today's `RelayUnsentError`;
 * - `accepted` — the daemon accepted the session: the leg is the winner, and a failure is the session's.
 */
type Phase = 'walking' | 'carrying' | 'accepted';

class WalkingSocket implements ScopedSocket {
  readonly adapted: CarrierWalkSocket;
  #socket: RelayCarrierSocket | undefined;
  #method: ConnectionMethod = { kind: 'webrtc' };
  #phase: Phase = 'walking';
  /** Binds the leg being dialled to this session (its first frame, or a write before one). */
  #carryLeg: (() => void) | undefined;
  /** The acceptance deadline of the leg this session is bound to: armed until the daemon accepts. */
  #cancelAcceptance: (() => void) | undefined;
  /** The race this session is running, until it is decided. */
  #race: Race | undefined;
  /** The leg it is dialling outside a race. */
  #alone: Contender | undefined;
  /** This side closed the session (the shell, the router, or the heartbeat): nothing after it is a drop. */
  #closedHere = false;
  #ended = false;
  #keyed = false;
  #lost = false;
  /** Held until the session finishes any pending handshake/decryption and asks to walk on, once. */
  #unsent: LegFailure | undefined;
  #servingSince: number | undefined;
  #lastHeardAt: number;
  /** The silence that closes this socket: when it falls due (absolute), and how to cancel it. */
  #pongDeadline: { readonly due: number; readonly cancel: () => void } | undefined;
  #forgiven = false;
  /**
   * When each ping still waiting for its pong was sent, oldest first. Every carrier answers a ping with ONE pong, in
   * order, on a live socket (see {@link #ponged}), so the next pong answers the head of this queue. Bounded by
   * {@link PINGS_IN_FLIGHT_MAX}.
   */
  #pingSentAts: number[] = [];
  /** The last {@link RTT_WINDOW} round trips this session measured: the keepalive deadline follows their median. */
  #rtts: number[] = [];
  /** The leg this session is dialling or bound to: the one dialled again when its link says it is full. */
  #leg: WalkLeg | undefined;
  /** When the leg this session is bound to was dialled, and when the daemon accepted it (monotonic): its own handshake. */
  #dialledAt: number | undefined;
  #acceptedAt: number | undefined;
  /** Pongs still to arrive for pings that fell off the full queue: they are read, and never measured. */
  #pongsUnmatched = 0;
  #stopKeepalive: (() => void) | undefined;
  /**
   * The close code of the accepted carrier that ended under this browser, until the shell says whether a request was
   * lost with it. An idle drop is not the carrier failing a request: the winner is kept (today's `onClose` only logs
   * the drop), and the next session redials it first.
   */
  #droppedWith: number | undefined;
  /** Told by the observer at acceptance: run once when this accepted session ends. */
  #onEnded: (() => void) | undefined;
  readonly #untrack: () => void;

  constructor(
    private readonly deps: CarrierSocketDependencies,
    private readonly walk: Walk,
    private readonly events: CarrierSocketEvents,
  ) {
    this.#lastHeardAt = deps.now();
    this.adapted = {
      lost: () => {
        // The raw close may already have ended this socket while the session was still verifying its handshake.
        this.#lost = true;
        this.#carrierEnded(1006, 'the connection was lost', { close: 'connection lost' });
      },
      keyed: () => {
        this.#keyed = true;
      },
      send: bytes => {
        const socket = this.#carryOnSend();
        if (socket === undefined) return;
        socket.send(bytes);
        this.#carried('out', bytes.byteLength);
      },
      sendText: text => {
        const socket = this.#carryOnSend();
        if (socket === undefined) return;
        socket.sendText(text);
        this.#carried('out', utf8Length(text));
      },
      close: (code, reason) => this.#closeFromSession(code ?? 1000, reason ?? 'the browser closed this session'),
      accepted: () => this.#accept(),
      onward: () => this.#onward(),
      requestLost: () => this.#requestLost(),
    };
    walk.observer.started?.();
    this.#untrack = walk.scope.track(this);
    void this.#walk();
  }

  carrier(): ConnectionMethod | undefined {
    return this.#socket === undefined ? undefined : this.#method;
  }

  /**
   * A ping now with the short deadline (today's `checkSessionLiveness`): the browser said the network may have changed
   * under a session it holds. Only a session the daemon ACCEPTED is held; a shorter deadline already armed stays.
   */
  checkLiveness(): void {
    if (this.#ended || this.#phase !== 'accepted') return;
    this.#ping(LIVENESS_CHECK_DEADLINE_MS);
  }

  askForLife(): void {
    if (this.#ended || this.#phase !== 'accepted') return;
    this.#ping(this.#keepaliveDeadline());
  }

  move(): void {
    if (!this.#ended && this.#phase === 'accepted') this.events.onMove?.();
  }

  /** The router closes this session (an unpair, a re-pair, a new preference, a withdrawn carrier), saying why. */
  cancel(reason: string): void {
    if (this.#ended) return;
    this.#closedHere = true;
    this.#unsent = undefined;
    this.#stop();
    this.#socket?.close(1000, reason);
    this.#end(1000, reason, undefined, true);
  }

  follow(leg: WalkLeg): void {
    if (this.#ended || this.#phase === 'accepted') return;
    this.walk.divert(leg);
    if (this.#phase !== 'walking') return;
    // Nothing of the session has left or arrived yet, so its legs are closed unbooked: they neither fail nor win.
    if (this.#race !== undefined) {
      this.#race.pass(leg);
      return;
    }
    const alone = this.#alone;
    if (alone === undefined || alone.over()) return;
    if (alone.leg.quiet === undefined && alone.leg.method.kind !== leg.method.kind)
      this.walk.owe(() => Promise.resolve(alone.leg));
    alone.abort();
  }

  /**
   * The session wrote before any frame arrived. It does not today; if it ever does, the leg it wrote on is the
   * session's carrier from that byte on, because a byte that left cannot be replayed on another.
   */
  #carryOnSend(): RelayCarrierSocket | undefined {
    if (this.#phase === 'walking') this.#carryLeg?.();
    return this.#socket;
  }

  #staleReason(): string | undefined {
    const reason = this.walk.scope.stale();
    if (reason !== undefined) this.cancel(reason);
    return reason;
  }

  /**
   * A request on this accepted session failed because the carrier ended under it (today's request path, which forgets
   * the remembered carrier when a request on it fails). A device refusal is the daemon's answer, not the carrier's.
   */
  #requestLost(): void {
    const code = this.#droppedWith;
    this.#droppedWith = undefined;
    if (code === undefined) return;
    this.walk.observer.lost?.(this.#method);
  }

  /**
   * The link said it is full (`4429`): too many sessions are awaiting a credential, a slot frees within seconds. Not when
   * every place of the machine is taken: that lasts until a page closes, and the page says so at the first refusal.
   */
  #linkFull(code: number, reason: string): boolean {
    return code === RELAY_CLOSE_CODES.rendezvousBusy && !reason.includes(RELAY_PLACES_TAKEN);
  }

  /** Whether `leg`, whose link was full, is dialled again. Not for an extra stream: its page asks again when it is its turn. */
  #retryBusy(leg: WalkLeg): boolean {
    return this.events.extra !== true && this.walk.retryBusy(leg);
  }

  /**
   * A stream the rendezvous refused for its session ceiling is answered as it is, never walked onward (today's stream
   * walk rethrows `rendezvousBusy`): another carrier would hide the refusal behind whatever it said instead.
   */
  #streamRefused(code: number): boolean {
    return this.events.stream === true && code === RELAY_CLOSE_CODES.rendezvousBusy;
  }

  async #walk(): Promise<void> {
    try {
      for (;;) {
        // ASKED BEFORE EVERY ATTEMPT (today's `#assertCurrent`): an unpair or a new preference can land between any
        // two legs, and every leg after it would be dialled for a pairing that no longer exists.
        if (this.#ended || this.#phase !== 'walking' || this.#staleReason() !== undefined) return;
        const step = await this.walk.next();
        if (this.#ended || this.#phase !== 'walking' || this.#staleReason() !== undefined) return;
        if (step === undefined) break;
        if (step.kind === 'untried') {
          this.walk.observer.untried(step.method, step.detail);
          continue;
        }
        const carried = step.kind === 'race' ? await this.#tryRace(step) : await this.#tryLeg(step.leg);
        if (carried || this.#ended) return;
      }
    } catch (error) {
      this.walk.failures.push({
        method: this.#method,
        code: RELAY_CLOSE_CODES.protocolError,
        reason: error instanceof Error ? error.message : String(error),
        opened: false,
      });
    }
    if (this.#ended || this.#phase !== 'walking' || this.#staleReason() !== undefined) return;
    this.walk.finish();
    const close = this.walk.observer.exhausted(this.walk.failures);
    this.#end(close.code, close.reason, close.identityReplaced);
  }

  /** Records one leg that did not carry a session the daemon accepted. */
  #legFailed(failure: LegFailure, leg: WalkLeg | undefined): void {
    if (leg?.quiet !== undefined) {
      leg.quiet(failure.opened);
      return;
    }
    if (this.walk.scope.stale() !== undefined) return;
    const era = leg?.era?.();
    const dated = era === undefined ? failure : { ...failure, era };
    this.walk.failures.push(dated);
    this.walk.observer.failed(dated);
  }

  /**
   * Dials two legs: `lead` now, `follower` after the head start (at once when the lead fails first). The first leg to
   * carry a frame binds the session and every other socket is closed, having been sent nothing: this side sends
   * nothing before the first frame (see the header), so the loser carried no byte of the session. Resolves `true` once
   * a leg is bound, `false` when both failed. A leg the race did not use up — closed, or never dialled — is owed to the
   * walk, because the winner may still fail before the daemon accepts it.
   */
  async #tryRace(step: RaceStep): Promise<boolean> {
    const { lead, follower, headStartMs, look } = step;
    let resolvedFollower: Promise<WalkLeg | undefined> | undefined;
    const resolveFollower = (): Promise<WalkLeg | undefined> =>
      (resolvedFollower ??= follower().catch(() => undefined));
    let followerDialled = false;
    let abandon: () => void = () => undefined;
    const race: Race = {
      contenders: [],
      bound: undefined,
      passed: false,
      pass: way => {
        race.passed = true;
        if (lead.method.kind !== way.method.kind) this.walk.owe(() => Promise.resolve(lead));
        this.walk.owe(async () => {
          const other = await resolveFollower();
          return other?.method.kind === way.method.kind ? undefined : other;
        });
        race.busy.length = 0;
        race.refusal = undefined;
        for (const each of race.contenders) each.abort();
        abandon();
      },
      refusal: undefined,
      busy: [],
      won: winner => {
        if (race.bound !== undefined || race.passed || this.#ended) return false;
        race.bound = winner;
        for (const other of race.contenders) {
          if (other === winner || other.over()) continue;
          other.abort();
          if (other.leg.quiet !== undefined) continue;
          const waited = Math.max(0, this.#mono() - other.dialledAt);
          const noun = describeConnectionMethod(winner.leg.method).noun;
          this.walk.observer.outraced?.(
            other.leg.method,
            `no answer within ${(waited / 1_000).toFixed(1)} s; ${noun} answered first`,
          );
          this.walk.owe(() => Promise.resolve(other.leg));
        }
        // The follower was never dialled: it is still owed, in case the winner fails before the daemon accepts it.
        if ((winner.leg === lead || winner.leg.quiet !== undefined) && !followerDialled) this.walk.owe(resolveFollower);
        return true;
      },
    };
    this.#race = race;
    this.#method = lead.method;
    this.#carryLeg = () => (race.contenders.find(c => !c.over() && c.opened()) ?? race.contenders[0])?.carry();
    let cancelLook: () => void = () => undefined;
    const carried = await new Promise<boolean>(resolve => {
      abandon = () => resolve(false);
      const lookIn = (delayMs: number): void => {
        if (look === undefined) return;
        cancelLook = once(this.deps, delayMs, () => {
          // A race that is over looks no more: the session goes on, and may be on another carrier by now.
          if (this.#race !== race || race.bound !== undefined || race.passed || this.#ended) return;
          // Its carrier is still being asked in this very race: one question at a time.
          const asked = race.contenders.some(each => !each.over() && each.leg.method.kind === look.method.kind);
          const leg = asked || this.walk.scope.stale() !== undefined ? undefined : look.leg();
          if (leg === undefined) {
            lookIn(look.everyMs);
            return;
          }
          void this.#tryLeg(leg, race).then(won => {
            if (won) resolve(true);
            else if (this.#race === race) lookIn(look.everyMs);
          });
        });
      };
      if (look !== undefined) lookIn(look.afterMs);
      let running = 1;
      let started = false;
      let cancelHeadStart: () => void = () => undefined;
      const ended = (won: boolean): void => {
        if (won) {
          resolve(true);
          return;
        }
        // Closed for the leg that won: that one's own answer ends the race.
        if (race.bound !== undefined) return;
        running -= 1;
        if (running > 0) return;
        if (!started && race.bound === undefined && !race.passed) startFollower();
        else resolve(false);
      };
      const dialFollower = async (): Promise<boolean> => {
        const leg = await resolveFollower();
        if (leg === undefined || race.bound !== undefined || race.passed) return false;
        if (this.#ended || this.#staleReason() !== undefined) return false;
        followerDialled = true;
        return await this.#tryLeg(leg, race);
      };
      const startFollower = (): void => {
        if (started || race.bound !== undefined || race.passed || this.#ended) return;
        started = true;
        cancelHeadStart();
        running += 1;
        dialFollower().then(ended, () => ended(false));
      };
      // From the lead's own first dial: a lead that waits for its place is not a slow one, and a redial gets no second one.
      let led = false;
      const headStart = (): void => {
        if (led || started) return;
        led = true;
        cancelHeadStart = once(this.deps, headStartMs, startFollower);
      };
      this.#tryLeg(lead, race, headStart).then(ended, () => ended(false));
    });
    this.#race = undefined;
    // A look that is out when the race's own legs are done is not waited for: the walk goes on.
    cancelLook();
    if (!carried) for (const each of race.contenders) each.abort();
    if (!carried) this.#carryLeg = undefined;
    this.#settleBusy(race, carried);
    if (!carried && race.refusal !== undefined) this.#end(race.refusal.code, race.refusal.reason);
    // A republish that landed while the race held no carrier could not withdraw it: it is asked here, before this
    // session speaks.
    if (carried) this.#staleReason();
    return carried;
  }

  /**
   * A race is over: books the legs a full link refused during it. When nothing carried and the session goes on, the first
   * such leg is dialled again on its own after a jittered wait (the walk's busy retry, so a dead tunnel and a full relay
   * behave as the relay alone did); a leg that cannot be, or that lost to a winner, is booked as failed.
   */
  #settleBusy(race: Race, carried: boolean): void {
    let retrying = false;
    for (const { leg, failure } of race.busy) {
      if (this.#ended) return;
      if (!carried && !retrying && this.#retryBusy(leg)) {
        retrying = true;
        continue;
      }
      this.#legFailed(failure, leg);
      if (!carried && this.#streamRefused(failure.code)) race.refusal ??= failure;
    }
  }

  /**
   * Dials one leg; resolves `true` once it carried the first frame (the session is bound to it), `false` before. In a
   * `race` the session is bound only if this leg's frame is the first of the race's legs. `onDial` is told each time the leg
   * is really dialled: at once, or when a leg that waited gets its place.
   */
  #tryLeg(leg: WalkLeg, race?: Race, onDial?: () => void): Promise<boolean> {
    return new Promise<boolean>(resolve => {
      let socket: RelayCarrierSocket;
      if (race === undefined) this.#method = leg.method;
      try {
        socket = leg.open();
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        this.#legFailed({ method: leg.method, code: RELAY_CLOSE_CODES.protocolError, reason, opened: false }, leg);
        resolve(false);
        return;
      }
      let dialledAt = this.#mono();
      if (socket.waiting?.() !== true) onDial?.();
      if (race === undefined) {
        this.#socket = socket;
        this.#leg = leg;
        this.#dialledAt = dialledAt;
      }
      let opened = false;
      let stage: 'dialling' | 'carrying' | 'over' = 'dialling';
      /** The walk moves past this leg: nothing it carried reached the session. */
      const passOver = (code: number, reason: string, acceptanceDeadline?: true): void => {
        if (stage !== 'dialling') return;
        stage = 'over';
        cancelDeadlines();
        if (!this.#ended) {
          const failure: LegFailure = {
            method: leg.method,
            code,
            reason,
            opened,
            ...(acceptanceDeadline === undefined ? {} : { acceptanceDeadline }),
          };
          if (race !== undefined && leg.quiet === undefined && this.#linkFull(code, reason)) {
            // A full link in a race is that leg losing, but only while another leg can still win: it is settled with the race.
            race.busy.push({ leg, failure });
          } else {
            this.#legFailed(failure, leg);
            if (race !== undefined && leg.quiet === undefined && this.#streamRefused(code)) race.refusal = failure;
          }
        }
        resolve(false);
      };
      // THE ACCEPTANCE DEADLINE (today's `driveRelaySession` `deadline`): it covers getting the session ACCEPTED, not
      // just a first frame — a carrier that only ever answers heartbeats has not opened a session.
      const missed = (): void => {
        if (stage === 'dialling') {
          socket.close(RELAY_CLOSE_CODES.heartbeatTimeout, NO_SESSION);
          passOver(RELAY_CLOSE_CODES.heartbeatTimeout, 'the rendezvous did not open a session in time', true);
          return;
        }
        if (stage !== 'carrying' || this.#phase !== 'carrying' || !current()) return;
        this.#carrierEnded(RELAY_CLOSE_CODES.heartbeatTimeout, 'the rendezvous did not open a session in time', {
          close: NO_SESSION,
          acceptanceDeadline: true,
        });
      };
      const silent = (): void => {
        if (stage !== 'dialling') return;
        socket.close(RELAY_CLOSE_CODES.heartbeatTimeout, NO_SESSION);
        passOver(RELAY_CLOSE_CODES.heartbeatTimeout, 'nothing was heard');
      };
      let cancelDeadline = (): void => undefined;
      let cancelSilence = (): void => undefined;
      const cancelDeadlines = (): void => {
        cancelSilence();
        cancelDeadline();
      };
      const timed = (): void => {
        cancelDeadlines();
        cancelDeadline = once(this.deps, leg.deadlineMs, missed);
        if (leg.silentMs !== undefined) cancelSilence = once(this.deps, leg.silentMs, silent);
      };
      // One that waits for its place is timed from its dial: the wait is neither a silent carrier nor a slow link.
      if (socket.waiting?.() !== true) timed();
      socket.onWait = cancelDeadlines;
      // Its walk may have gone stale while it waited (a republish that no longer names the address): then nothing is dialled.
      socket.wanted = () => !this.#ended && this.walk.scope.stale() === undefined;
      socket.onDial = () => {
        if (stage !== 'dialling') return;
        timed();
        dialledAt = this.#mono();
        if (this.#socket === socket) this.#dialledAt = dialledAt;
        onDial?.();
      };
      /** Only the leg the session is bound to speaks to it; a leg the walk moved past is closed and ignored. */
      const current = (): boolean => this.#socket === socket;
      const carry = (): void => {
        if (stage !== 'dialling') return;
        if (race !== undefined) {
          if (!race.won(contender)) return;
          this.#socket = socket;
          this.#method = leg.method;
          this.#leg = leg;
          this.#dialledAt = dialledAt;
        }
        stage = 'carrying';
        cancelSilence();
        this.#carryLeg = undefined;
        this.#phase = 'carrying';
        this.#cancelAcceptance = cancelDeadline;
        this.#keepalive();
        resolve(true);
      };
      const contender: Contender = {
        leg,
        // Read when asked: a leg that waited for its place is dialled after this is made.
        get dialledAt() {
          return dialledAt;
        },
        abort: () => {
          if (stage !== 'dialling') return;
          stage = 'over';
          cancelDeadlines();
          socket.close(1000, 'another carrier answered first');
          resolve(false);
        },
        opened: () => opened,
        carry,
        over: () => stage !== 'dialling',
      };
      if (race === undefined) {
        this.#carryLeg = carry;
        this.#alone = contender;
      } else race.contenders.push(contender);
      const inbound = (): boolean => {
        if (stage === 'dialling') carry();
        return stage === 'carrying' && current() && !this.#ended;
      };
      socket.onOpen = () => {
        opened = true;
        leg.quiet?.(true);
      };
      socket.onText = text => {
        if (!inbound()) return;
        this.#carried('in', utf8Length(text));
        // The round trip is worked out first (it reads `#forgiven`, which `#alive` clears) but reported last: the
        // observer is a reader of the link, so a failure in it must never come before, or into, the receive path.
        const sample = text === HEARTBEAT_RESPONSE ? this.#ponged() : undefined;
        this.#alive();
        this.events.onText(text);
        if (sample !== undefined) this.#report(sample);
      };
      socket.onBinary = bytes => {
        // The rendezvous explains a refusal (a control `error` on its own id) BEFORE it hangs up: while dialling that is
        // the leg's refusal, not a leg carrying — else the session fails inside the shell with the operator's words.
        if (stage === 'dialling') {
          const refusal = rendezvousRefusal(bytes);
          if (refusal !== undefined) {
            socket.close(refusal.code, refusal.reason);
            refuseWhileDialling(refusal.code, refusal.reason);
            return;
          }
        }
        if (!inbound()) return;
        this.#carried('in', bytes.byteLength);
        this.#alive();
        this.events.onBinary(bytes);
      };
      /** The rendezvous refused this leg: a stream's ceiling ends the stream, anything else moves the walk on. */
      const refuseWhileDialling = (code: number, reason: string): void => {
        if (leg.quiet !== undefined) {
          passOver(code, reason);
          return;
        }
        // A full link is dialled again, on this same leg, before it counts as a refusal (a stream's included). In a race
        // it is that leg losing while the other leg is in flight; once the race is over with no winner the leg is
        // dialled again (`#settleBusy`), so its retries are the same as a walk with no race.
        if (
          race === undefined &&
          this.#linkFull(code, reason) &&
          stage === 'dialling' &&
          !this.#ended &&
          this.#retryBusy(leg)
        ) {
          stage = 'over';
          cancelDeadline();
          resolve(false);
          return;
        }
        if (race === undefined && this.#streamRefused(code)) {
          stage = 'over';
          cancelDeadline();
          this.walk.observer.refused?.({ method: leg.method, code, reason, opened });
          this.#end(code, reason);
          resolve(false);
          return;
        }
        passOver(code, reason);
      };
      socket.onClose = (code, reason) => {
        if (stage === 'dialling') {
          refuseWhileDialling(code, reason);
          return;
        }
        if (stage !== 'carrying' || !current()) return;
        stage = 'over';
        this.#carrierEnded(code, reason);
      };
    });
  }

  /** The daemon accepted the session (the shell's `ready()` resolved): this leg is the session's, and the winner. */
  #accept(): void {
    if (this.#ended || this.#phase !== 'carrying') return;
    this.#cancelAcceptance?.();
    this.#cancelAcceptance = undefined;
    this.#phase = 'accepted';
    this.#socket?.proved?.();
    this.#acceptedAt = this.#mono();
    this.#servingSince = this.deps.now();
    // The walk of an ended pairing publishes nothing, nor does a session being closed under it. A walk whose entry a
    // republish replaced is only stale (it dials nothing more): the session it carried is still counted.
    if (this.walk.scope.pairingEnded() !== undefined) return;
    if (this.#dialledAt !== undefined) {
      try {
        this.walk.observer.handshake?.(this.#method, this.#acceptedAt - this.#dialledAt);
      } catch {
        // Whatever the reader does with it, the accepted carrier is unaffected.
      }
    }
    this.#onEnded = this.walk.observer.committed(this.#method);
  }

  /** The dial for a fresh session on the walk's next leg, when this session ended unsent and the walk is current. */
  #onward(): CarrierDial | undefined {
    const failure = this.#unsent;
    this.#unsent = undefined;
    if (failure === undefined) return undefined;
    if (this.walk.scope.stale() !== undefined || this.walk.finished()) return undefined;
    // A close may have landed while verification was awaiting crypto. Publish only after the session settles that
    // boundary: a verified or rejected handshake's raw close cannot prove replacement or stop a stream walk.
    const settled = this.#keyed || this.#lost ? { ...failure, code: 1006, reason: 'the connection was lost' } : failure;
    if (this.#leg?.quiet !== undefined) {
      this.#legFailed(failure, this.#leg);
      return events => new WalkingSocket(this.deps, this.walk, events).adapted;
    }
    // The link was full when this session opened: the same leg is dialled again, after a jittered wait, not passed over.
    if (this.#linkFull(settled.code, settled.reason) && this.#leg !== undefined && this.#retryBusy(this.#leg))
      return events => new WalkingSocket(this.deps, this.walk, events).adapted;
    this.#legFailed(settled, this.#leg);
    if (this.#streamRefused(settled.code)) return undefined;
    return events => new WalkingSocket(this.deps, this.walk, events).adapted;
  }

  /**
   * The session itself closed its socket. Before acceptance that is the session refusing what this leg carried (a
   * wrong daemon, a refused hello): nothing was sent, so the leg failed and the walk may go on. After, it is a close
   * this side made.
   */
  #closeFromSession(code: number, reason: string): void {
    if (this.#ended) {
      // THE DAEMON'S SEALED VERDICT IS NOT THE CARRIER FAILING: the rendezvous's close can land while the session is still
      // opening the sealed `session-end` that came before it, so `#carrierEnded` has already booked a drop. The session then
      // concludes and closes with this code, which says the daemon answered — that answer was the request's, and the
      // winner it came over is kept. Whichever of the close and the verdict is handled first, the outcome is the same.
      if (code === RELAY_SESSION_CONCLUDED_CLOSE_CODE) this.#droppedWith = undefined;
      return;
    }
    const phase = this.#phase;
    this.#closedHere = true;
    this.#stop();
    this.#cancelAcceptance?.();
    this.#socket?.close(code, reason);
    if (phase === 'carrying' && !this.#streamRefused(code)) this.#unsentFailure(code, reason);
    this.#end(code, reason);
  }

  #unsentFailure(code: number, reason: string, acceptanceDeadline?: true): void {
    this.#unsent = {
      method: this.#method,
      code,
      reason,
      opened: true,
      ...(acceptanceDeadline === undefined ? {} : { acceptanceDeadline }),
    };
  }

  /**
   * The carrier this session is bound to ended (it closed, missed its acceptance deadline, or stopped answering the
   * heartbeat). Before acceptance: unsent, the walk may go on — except a stream the rendezvous refused for its
   * ceiling. After: a drop, kept until the shell says a request was lost with it (`requestLost`); only then is the
   * winner forgotten (today forgets it when a request on it fails, never on an idle drop).
   */
  #carrierEnded(
    code: number,
    reason: string,
    options: { readonly close?: string; readonly acceptanceDeadline?: true } = {},
  ): void {
    if (this.#ended) return;
    if (this.#keyed) code = 1006;
    const phase = this.#phase;
    this.#stop();
    this.#cancelAcceptance?.();
    if (options.close !== undefined) {
      this.#socket?.close(code === 1006 ? 1000 : code, options.close);
    }
    if (phase === 'carrying') this.#unsentFailure(code, reason, options.acceptanceDeadline);
    else if (phase === 'accepted' && !this.#closedHere) {
      this.#dropped(code, reason);
      this.#droppedWith = code;
    }
    if (options.close !== undefined) this.#closedHere = true;
    this.#end(code, reason);
  }

  /** The clock the heartbeat reads: one that cannot be set back, where the page has one. */
  #mono(): number {
    return (this.deps.monotonic ?? this.deps.now)();
  }

  #keepalive(): void {
    let live = true;
    const tick = (): void => {
      if (!live) return;
      this.#ping(this.#keepaliveDeadline());
      this.deps.after(KEEPALIVE_INTERVAL_MS, tick);
    };
    this.deps.after(KEEPALIVE_INTERVAL_MS, tick);
    this.#stopKeepalive = () => {
      live = false;
    };
  }

  /**
   * How long the next ping may go unanswered: from the median of the round trips this session has measured, or — before
   * it has measured one — from the larger of the last one known to this machine and this socket's own handshake. The
   * machine's may have been measured over another link (a clean LAN, then a 2 s mobile one), and the handshake took
   * several round trips of THIS link, so it is never less than one. Nothing known is the unmeasured floor, and the cap
   * holds for any sample, so a dead socket is always found within it.
   */
  #keepaliveDeadline(): number {
    if (this.#rtts.length > 0) return keepaliveDeadlineMs(this.#rtts);
    const known = this.walk.observer.knownRtt?.();
    const handshake = this.#dialledAt === undefined ? undefined : (this.#acceptedAt ?? this.#mono()) - this.#dialledAt;
    const seeds = [known, handshake].filter((ms): ms is number => ms !== undefined);
    return keepaliveDeadlineMs(seeds.length === 0 ? [] : [Math.max(...seeds)]);
  }

  #ping(withinMs: number): void {
    this.#socket?.sendText(HEARTBEAT_REQUEST);
    // Counted only once the daemon accepted the session: a pong is only ever measured from then on.
    if (this.#phase === 'accepted') this.#observed(() => this.walk.observer.pinged?.(this.#method));
    this.#carried('out', HEARTBEAT_REQUEST.length);
    if (this.#pingSentAts.length >= PINGS_IN_FLIGHT_MAX) {
      // Never reached while the deadline closes a silent socket; if it is, the oldest ping is given up and its pong,
      // should one still come, is skipped so the queue stays aligned with the pongs.
      this.#pingSentAts.shift();
      this.#pongsUnmatched += 1;
    }
    this.#pingSentAts.push(this.#mono());
    this.#armDeadline(withinMs);
  }

  #armDeadline(withinMs: number): void {
    // A deadline that falls due EARLIER replaces one armed; a later one never relaxes it. The comparison is of absolute
    // times: a longer wait begun later (a fresh ping after the link's median moved) must not push a due close back.
    const armedAt = this.#mono();
    const due = armedAt + withinMs;
    if (this.#pongDeadline !== undefined && this.#pongDeadline.due <= due) return;
    this.#pongDeadline?.cancel();
    const cancel = once(this.deps, withinMs, () => {
      this.#pongDeadline = undefined;
      if (!this.#forgiven && this.#mono() - armedAt - withinMs > HEARTBEAT_LATE_TOLERANCE_MS) {
        this.#forgiven = true;
        this.#ping(LIVENESS_CHECK_DEADLINE_MS);
        return;
      }
      const reason = `the carrier showed no sign of life for ${String(withinMs / 1_000)} s after a heartbeat`;
      this.#carrierEnded(RELAY_CLOSE_CODES.heartbeatTimeout, reason, { close: NO_HEARTBEAT });
    });
    this.#pongDeadline = { due, cancel };
  }

  /**
   * A `fy-pong` arrived: the round trip of the ping it answers, or `undefined` when that cannot be said. Only a pong
   * counts — other traffic proves life but not a round trip — and a ping that went late because the page was frozen
   * (`#forgiven`) measured the page, not the link.
   *
   * A pong is not tagged with its ping, and does not need to be: every carrier this session crosses answers each
   * `fy-ping` with exactly one `fy-pong`, in order, for as long as the socket is open — the daemon's direct and
   * tunnel listener (`direct-carrier.ts`) and its WebRTC session (`webrtc/session.ts`, over an `ordered`, fully
   * reliable data channel) reply to every ping, and the rendezvous edge auto-responds to every one
   * (`WebSocketRequestResponsePair`). So the oldest unanswered ping is the one this pong answers, even while later
   * pings are already out (a link slower than the ping interval).
   */
  #ponged(): number | undefined {
    if (this.#pongsUnmatched > 0) {
      this.#pongsUnmatched -= 1;
      return undefined;
    }
    const sentAt = this.#pingSentAts.shift();
    if (sentAt === undefined || this.#forgiven || this.#phase !== 'accepted') return undefined;
    const ms = Math.max(0, this.#mono() - sentAt);
    this.#rtts.push(ms);
    if (this.#rtts.length > RTT_WINDOW) this.#rtts.shift();
    return ms;
  }

  /** Tells the observer one round trip; whatever it does, it never reaches this socket. */
  #report(ms: number): void {
    if (this.#ended) return;
    this.#observed(() => this.walk.observer.rtt?.(this.#method, ms));
  }

  /** Tells the observer the session carried `bytes` (only on a session that is serving). */
  #carried(direction: 'in' | 'out', bytes: number): void {
    if (this.#ended || this.#phase !== 'accepted') return;
    this.#observed(() => this.walk.observer.carried?.(this.#method, direction, bytes));
  }

  /** Whatever an observer does, it never reaches this socket: a failed reader loses its sample and nothing else. */
  #observed(tell: () => void): void {
    try {
      tell();
    } catch {
      // The link-quality reader failed: the carrier is unaffected, and the sample is simply lost.
    }
  }

  #alive(): void {
    this.#lastHeardAt = this.deps.now();
    this.#forgiven = false;
    this.#pongDeadline?.cancel();
    this.#pongDeadline = undefined;
  }

  #dropped(code: number, reason: string): void {
    const since = this.#servingSince;
    if (since === undefined) return;
    this.#servingSince = undefined;
    const now = this.deps.now();
    this.walk.observer.dropped?.(this.#method, {
      code,
      reason,
      livedMs: now - since,
      lastHeardMs: now - this.#lastHeardAt,
    });
  }

  #stop(): void {
    this.#stopKeepalive?.();
    this.#stopKeepalive = undefined;
    this.#pongDeadline?.cancel();
    this.#pongDeadline = undefined;
  }

  #end(code: number, reason: string, identityReplaced?: true, localFence?: true): void {
    if (this.#ended) return;
    this.#ended = true;
    for (const contender of this.#race?.contenders ?? []) contender.abort();
    this.#untrack();
    const onEnded = this.#onEnded;
    this.#onEnded = undefined;
    onEnded?.();
    this.walk.observer.ended?.();
    this.events.onClose(code, reason, identityReplaced, localFence);
  }
}
