/**
 * WHILE A MACHINE IS AWAY, ONE WALK AT A TIME ASKS FOR IT.
 *
 * Every panel, stream and lane of a page retries on its own schedule. Against a machine that is away each of those is one
 * more arrival at its rendezvous, and the relay admits a fixed number of them a minute for the machine, whoever dials: a
 * page that keeps asking uses up the arrivals it needs itself the moment the machine is back.
 *
 * So while the connection model says `reconnecting` and no session to the machine is alive, new walks meet here. Each
 * attempt of the model's own loop (its timer, or `retryNow` when the browser says the network or the page came back) lets
 * ONE walk dial, the first that asks, also when it asks only after an attempt that nobody used. When it is carried, the
 * model turns `connected` and everything that waits dials at that moment.
 *
 * NOBODY WAITS FOR NOTHING. What a walk is for decides what it does meanwhile:
 *
 * - a STREAM waits, for as long as it takes: its caller has nothing to do but ask again;
 * - a READ waits only for a walk that is dialling now, and else ends at once with the last answer the machine's carriers
 *   gave, exactly as if it had dialled and heard it again;
 * - an ACT (a request that changes something: a person pressed) dials for itself, unless the machine was asked within
 *   {@link ACT_AGAIN_MS}, which is an answer young enough to give.
 *
 * And nobody waits for somebody who is gone or stuck: a walk let through that ends undecided hands its turn on; one that
 * is still dialling after {@link TURN_LASTS_MS} (a silent relay is given 45 s) keeps dialling, but the next goes beside it;
 * and one that may be dialling over a link that is gone is passed when the browser says so ({@link OutageGate.again}). The carrier-control
 * lane never comes here: its requests are part of the walk that was let through.
 */
import { ATTEMPT_LASTS_MS, type ConnectionHealth } from '../lib/connection-health.ts';

/** How long an attempt waits for a request to lead it before a waiting stream does. */
export const STREAM_LEADS_AFTER_MS = 250;

/** How long a walk whose session ended may take to go on with its next session before its turn is another's. */
export const TURN_KEPT_MS = 250;

/** The longest anybody waits for the walk that dials: the longest wait between two retries, so a silent carrier costs no more. */
export const TURN_LASTS_MS = ATTEMPT_LASTS_MS;

/** How old the last dial must be before an act dials for itself. */
export const ACT_AGAIN_MS = 3_000;

/** A walk let through at least this long ago may be dialling over a link that is gone: {@link OutageGate.again} passes it. */
export const LEADER_STALE_AFTER_MS = 1_000;

export type WalkPurpose = 'stream' | 'read' | 'act';

/** How the walk that was let through ended, for the ones that waited on it. */
export interface GateClose {
  readonly code: number;
  readonly reason: string;
}

/** One walk's place at the gate. */
export interface GateTurn {
  /** `undefined`: dial now. A close: end like the walk that asked last, without dialling. */
  readonly admitted: Promise<GateClose | undefined>;
  /** This walk is the one that asks for a machine that is away: it waits on nothing an earlier walk has begun. */
  asks(): boolean;
  /** This walk found nothing. */
  failed(close: GateClose): void;
  /** This walk's session ended. If it goes on with another one, {@link back} says so. */
  left(): void;
  /** The walk goes on with a fresh session. */
  back(): void;
}

interface Waiting {
  readonly purpose: WalkPurpose;
  readonly admit: (close?: GateClose) => void;
  /** When it was let through. */
  since: number;
  gone: boolean;
}

interface Line {
  readonly waiting: Set<Waiting>;
  /** The walk the last used attempt let through, while it dials. */
  leader: Waiting | undefined;
  /** The attempt that has had its walk; `undefined` before the first. */
  led: number | undefined;
  /** The attempt a stream was offered to, so a republished state arms no second timer. */
  offered: number | undefined;
  /** When a walk last dialled, and what the last one that found nothing ended with. */
  askedAt: number | undefined;
  last: GateClose | undefined;
}

const nothing = (): void => undefined;
const turnWith = (close?: GateClose): GateTurn => ({
  admitted: Promise.resolve(close),
  asks: () => false,
  failed: nothing,
  left: nothing,
  back: nothing,
});

export class OutageGate {
  readonly #lines = new Map<string, Line>();

  constructor(
    private readonly health: Pick<ConnectionHealth, 'state' | 'subscribe'>,
    private readonly after: (delayMs: number, run: () => void) => void,
    private readonly now: () => number,
  ) {}

  /** `carrying`: another session to this machine is alive, so it is not away, whatever one request met. */
  enter(daemonId: string, purpose: WalkPurpose, carrying: boolean): GateTurn {
    const state = this.health.state(daemonId);
    if (state.kind !== 'reconnecting' || carrying) return turnWith();
    const line = this.#line(daemonId);
    if (purpose === 'act' && (line.askedAt === undefined || this.now() - line.askedAt >= ACT_AGAIN_MS)) {
      line.askedAt = this.now();
      return {
        ...turnWith(),
        asks: () => true,
        failed: close => {
          line.last = close;
        },
      };
    }
    // The attempt has had its walk and nobody dials: what it heard is the answer.
    if (purpose !== 'stream' && line.led === state.attempt && line.leader === undefined && line.last !== undefined)
      return turnWith(line.last);
    let admit: Waiting['admit'] = nothing;
    const admitted = new Promise<GateClose | undefined>(resolve => {
      admit = resolve;
    });
    const waiting: Waiting = { purpose, admit, since: 0, gone: false };
    line.waiting.add(waiting);
    this.#moved(daemonId, line);
    return {
      admitted,
      asks: () => line.leader === waiting,
      failed: close => {
        // A walk that was passed answers for nobody any more.
        if (line.leader !== waiting) return;
        line.leader = undefined;
        line.last = close;
        for (const other of [...line.waiting]) {
          if (other.purpose === 'stream') continue;
          line.waiting.delete(other);
          other.admit(close);
        }
        // An attempt made while it dialled has had no walk of its own yet.
        this.#moved(daemonId, line);
      },
      left: () => {
        line.waiting.delete(waiting);
        if (line.leader !== waiting) return;
        waiting.gone = true;
        this.after(TURN_KEPT_MS, () => {
          if (line.leader === waiting && waiting.gone) this.#handOn(daemonId, line);
        });
      },
      back: () => {
        waiting.gone = false;
      },
    };
  }

  /**
   * The browser says the link changed or the page is shown again: a walk still dialling from before may be waiting on a
   * socket that is dead, and the ones behind it would wait out its deadline. The next one is let through beside it.
   */
  again(daemonId: string): void {
    const line = this.#lines.get(daemonId);
    if (line?.leader === undefined || this.now() - line.leader.since < LEADER_STALE_AFTER_MS) return;
    this.#handOn(daemonId, line);
  }

  /** The turn is free again, in the same attempt. */
  #handOn(daemonId: string, line: Line): void {
    line.leader = undefined;
    line.led = undefined;
    line.offered = undefined;
    this.#moved(daemonId, line);
  }

  #line(daemonId: string): Line {
    const held = this.#lines.get(daemonId);
    if (held !== undefined) return held;
    const line: Line = {
      waiting: new Set(),
      leader: undefined,
      led: undefined,
      offered: undefined,
      askedAt: undefined,
      last: undefined,
    };
    this.#lines.set(daemonId, line);
    this.health.subscribe(daemonId, () => this.#moved(daemonId, line));
    return line;
  }

  #moved(daemonId: string, line: Line): void {
    const state = this.health.state(daemonId);
    if (state.kind !== 'reconnecting') {
      line.leader = undefined;
      line.led = undefined;
      line.offered = undefined;
      line.askedAt = undefined;
      line.last = undefined;
      for (const waiting of [...line.waiting]) {
        line.waiting.delete(waiting);
        waiting.admit();
      }
      return;
    }
    if (state.attempt === 0 || line.led === state.attempt) return;
    const { attempt } = state;
    if (this.#lead(daemonId, line, attempt, false) || line.offered === attempt) return;
    line.offered = attempt;
    this.after(STREAM_LEADS_AFTER_MS, () => {
      if (line.offered === attempt && line.led !== attempt) this.#lead(daemonId, line, attempt, true);
    });
  }

  /** Lets one waiting walk through for `attempt`: a request, or with `streams` whoever waits. */
  #lead(daemonId: string, line: Line, attempt: number, streams: boolean): boolean {
    if (line.leader !== undefined) return true;
    const next = [...line.waiting].find(waiting => streams || waiting.purpose !== 'stream');
    if (next === undefined) return false;
    line.led = attempt;
    line.leader = next;
    line.askedAt = this.now();
    next.since = line.askedAt;
    line.waiting.delete(next);
    next.admit();
    this.after(TURN_LASTS_MS, () => {
      if (line.leader === next) this.#handOn(daemonId, line);
    });
    return true;
  }
}
