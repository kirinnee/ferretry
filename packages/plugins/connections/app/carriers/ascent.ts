/**
 * AUTO'S ONE MOVE OFF THE RELAY (`docs/relay-protocol.md` §15, "Auto moves once").
 *
 * Auto opens on the way that answers first, so nobody waits for WebRTC. Where that way is a relay, a better one is looked
 * for BESIDE it, and the page moves to it once, when it has really answered. This module holds only WHEN: one look at a
 * time per machine, none by a page nobody looks at, and never again soon after one that failed. What a look is, and what
 * moving means, is the router's.
 *
 * - A look that finds nothing is repeated after {@link LOOK_AGAIN_MS}: 30 s, 2 min, then every 10 min.
 * - A better way that FELL is not tried again before {@link FELL_AGAIN_MS}: 30 s the first time, then half an hour, so a
 *   line that lets WebRTC die every two minutes does not swing the page.
 * - A better way whose answers BECOME slow is left while it still carries ({@link SLOW_ANSWER_MS}), and counts as one that fell: a
 *   browser ends WebRTC on a line that needs seconds, and a new relay connection then takes minutes to stand. It is left only when
 *   the way back has really answered; where it does not, nothing changed and nothing is counted.
 * - Both counts start over once the better way carried for {@link CARRIED_MS}, and on another network, but for a network
 *   that wobbles at most once a minute ({@link ANEW_EVERY_MS}).
 */

/** The wait after the first, the second and every later look that found nothing. */
export const LOOK_AGAIN_MS: readonly [number, ...number[]] = [30_000, 120_000, 600_000];
/** The wait after a better way fell the first time, and every later time. */
export const FELL_AGAIN_MS: readonly [number, ...number[]] = [30_000, 1_800_000];
/** A better way that carried this long was a good one: its end is counted as the first again. */
export const CARRIED_MS = 600_000;
/** An answer that takes longer than this is a slow one. Twice the most a way may need to be moved to, so nothing swings between the two. */
export const SLOW_ANSWER_MS = 2_000;
/** Slow answers this far apart, with no quick one between them, are the line and not one late packet: a ping goes out every 5 s. */
export const SLOW_AGAIN_MS = 4_000;
/** Another network starts the counts over at most this often. */
export const ANEW_EVERY_MS = 60_000;
/**
 * After a network change, and when the page is shown again, the sessions it holds may be dead without anybody knowing. The
 * look waits this long, so its offer does not go into a relay session that the 4 s liveness check is about to end.
 */
export const SETTLE_MS = 5_000;
/** How soon it is looked again where nobody could be asked yet: nothing was sent, so nothing is counted. */
export const NOBODY_YET_MS = 1_000;

/**
 * What one look came to: WebRTC stands (`webrtc`), the page goes to the tunnel (`tunnel`), nothing better answers
 * (`nothing`), or there was nobody to ask through yet (`nobody`).
 */
export type LookOutcome = 'webrtc' | 'tunnel' | 'nothing' | 'nobody';

export interface AscentDependencies {
  readonly now: () => number;
  readonly after: (delayMs: number, run: () => void) => void;
  /** Whether somebody looks at the page: one in the background asks for nothing. */
  readonly seen: () => boolean;
  /** Whether this machine's page is on a relay under Auto, and there is a better way to look for. */
  readonly wanted: (daemonId: string) => boolean;
  readonly look: (daemonId: string, signal: AbortSignal) => Promise<LookOutcome>;
  /** A better way answered: the page's sessions go there now. */
  readonly move: (daemonId: string, to: 'webrtc' | 'tunnel') => void;
  /** Whether the relay the page came from answers now, and not later than WebRTC, whose last answer took `ms`. */
  readonly homeAnswers: (daemonId: string, ms: number, signal: AbortSignal) => Promise<boolean>;
  /** WebRTC still carries and has become too slow to stay on: the page's sessions go back to where they came from. */
  readonly leave: (daemonId: string) => void;
}

interface Climb {
  looking?: AbortController | undefined;
  /** When it moved up, while it is on what it moved to as far as anybody knows. */
  movedAt?: number | undefined;
  onWebRtc: boolean;
  /** When the first of the slow answers since the last quick one came. */
  slowSince?: number | undefined;
  /** The way back is being asked, or was asked in vain: not again before then. */
  askingHome?: AbortController | undefined;
  homeNotBefore?: number | undefined;
  empty: number;
  falls: number;
  notBefore: number;
  anewAt: number | undefined;
  /** The one wake-up that counts: a later one replaces it. */
  due?: number | undefined;
}

const step = (steps: readonly [number, ...number[]], count: number): number =>
  steps[Math.min(count, steps.length - 1)] ?? steps[0];

export class Ascent {
  readonly #climbs = new Map<string, Climb>();

  constructor(private readonly deps: AscentDependencies) {}

  #climb(daemonId: string): Climb {
    const held = this.#climbs.get(daemonId);
    if (held !== undefined) return held;
    const made: Climb = { onWebRtc: false, empty: 0, falls: 0, notBefore: 0, anewAt: undefined };
    this.#climbs.set(daemonId, made);
    return made;
  }

  /** The page moved to WebRTC and has not been told that it fell. */
  onWebRtc(daemonId: string): boolean {
    return this.#climbs.get(daemonId)?.onWebRtc === true;
  }

  /** Looks for a better way if this is the moment for it, or sees to it that it is looked for when it is. */
  consider(daemonId: string): void {
    const climb = this.#climb(daemonId);
    if (climb.looking !== undefined || climb.onWebRtc || !this.deps.seen() || !this.deps.wanted(daemonId)) return;
    // On a relay again after the tunnel it had moved to.
    if (climb.movedAt !== undefined) this.#ended(climb);
    const wait = climb.notBefore - this.deps.now();
    if (wait > 0) {
      this.#wake(daemonId, climb, climb.notBefore, wait);
      return;
    }
    const abort = new AbortController();
    climb.looking = abort;
    this.deps
      .look(daemonId, abort.signal)
      .catch((): LookOutcome => 'nothing')
      .then(outcome => {
        if (climb.looking !== abort) return;
        climb.looking = undefined;
        this.#looked(daemonId, climb, outcome);
      });
  }

  /** The page is shown again: whatever waited for that. */
  shown(): void {
    for (const [daemonId, climb] of [...this.#climbs]) {
      this.#settle(climb);
      this.consider(daemonId);
    }
  }

  #settle(climb: Climb): void {
    climb.notBefore = Math.max(climb.notBefore, this.deps.now() + SETTLE_MS);
  }

  #looked(daemonId: string, climb: Climb, outcome: LookOutcome): void {
    const now = this.deps.now();
    if (outcome === 'webrtc' || outcome === 'tunnel') {
      climb.movedAt = now;
      climb.onWebRtc = outcome === 'webrtc';
      climb.empty = 0;
      this.deps.move(daemonId, outcome);
      return;
    }
    const wait = outcome === 'nobody' ? NOBODY_YET_MS : step(LOOK_AGAIN_MS, climb.empty);
    if (outcome === 'nothing') climb.empty += 1;
    climb.notBefore = now + wait;
    this.consider(daemonId);
  }

  #wake(daemonId: string, climb: Climb, at: number, wait: number): void {
    if (climb.due === at) return;
    climb.due = at;
    this.deps.after(wait, () => {
      if (climb.due !== at || this.#climbs.get(daemonId) !== climb) return;
      climb.due = undefined;
      this.consider(daemonId);
    });
  }

  /** What the page had moved to carries it no more: how soon it is tried again depends on how long it carried. */
  #ended(climb: Climb): void {
    const now = this.deps.now();
    if (now - (climb.movedAt ?? now) >= CARRIED_MS) climb.falls = 0;
    climb.movedAt = undefined;
    climb.onWebRtc = false;
    climb.slowSince = undefined;
    climb.homeNotBefore = undefined;
    this.#stopAsking(climb);
    climb.notBefore = now + step(FELL_AGAIN_MS, climb.falls);
    climb.falls += 1;
  }

  /**
   * A ping over WebRTC was answered after `ms`: a line that stays slow is left before the browser ends it. `busy`: the page's own
   * traffic was in the way (a large upload), so the answer says nothing about the line.
   */
  answered(daemonId: string, ms: number, busy: boolean): void {
    const climb = this.#climbs.get(daemonId);
    if (climb?.onWebRtc !== true) return;
    const now = this.deps.now();
    if (busy || ms <= SLOW_ANSWER_MS) climb.slowSince = undefined;
    else if (climb.slowSince === undefined) climb.slowSince = now;
    else if (now - climb.slowSince >= SLOW_AGAIN_MS && now >= (climb.homeNotBefore ?? 0))
      this.#askHome(daemonId, climb, ms);
  }

  #askHome(daemonId: string, climb: Climb, ms: number): void {
    if (climb.askingHome !== undefined) return;
    const abort = new AbortController();
    climb.askingHome = abort;
    this.deps
      .homeAnswers(daemonId, ms, abort.signal)
      .catch(() => false)
      .then(answers => {
        if (climb.askingHome !== abort) return;
        climb.askingHome = undefined;
        if (!answers) climb.homeNotBefore = this.deps.now() + LOOK_AGAIN_MS[0];
        // The line became quick again meanwhile: there is no reason left.
        else if (climb.slowSince !== undefined) {
          this.#ended(climb);
          this.deps.leave(daemonId);
        }
      });
  }

  #stopAsking(climb: Climb): void {
    const asking = climb.askingHome;
    climb.askingHome = undefined;
    asking?.abort();
  }

  /** Whether a look is under way: it uses the connection it finds, and lets go of it itself. */
  looking(daemonId: string): boolean {
    return this.#climbs.get(daemonId)?.looking !== undefined;
  }

  /** WebRTC does not carry any more. */
  fell(daemonId: string): void {
    const climb = this.#climbs.get(daemonId);
    if (climb?.onWebRtc === true) this.#ended(climb);
  }

  /** Another network: what was found, or not found, on the one before says nothing about this one. */
  anew(daemonId: string): void {
    const climb = this.#climbs.get(daemonId);
    if (climb === undefined) return;
    this.fell(daemonId);
    const now = this.deps.now();
    if (climb.anewAt === undefined || now - climb.anewAt >= ANEW_EVERY_MS) {
      climb.anewAt = now;
      climb.empty = 0;
      climb.falls = 0;
      climb.movedAt = undefined;
      climb.notBefore = 0;
    }
    this.#settle(climb);
    this.consider(daemonId);
  }

  /** The machine was unlocked: an offer it refused for that is worth making again now. */
  again(daemonId: string): void {
    const climb = this.#climbs.get(daemonId);
    if (climb === undefined || climb.falls > 0) return;
    climb.notBefore = 0;
    this.consider(daemonId);
  }

  /** The pairing or the preference it was for is over. */
  forget(daemonId: string): void {
    const climb = this.#climbs.get(daemonId);
    this.#climbs.delete(daemonId);
    const looking = climb?.looking;
    if (climb !== undefined) {
      climb.looking = undefined;
      this.#stopAsking(climb);
    }
    looking?.abort();
  }
}
