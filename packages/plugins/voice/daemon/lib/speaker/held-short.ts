import type { DroppedWindow } from './dropped.ts';

/**
 * A SHORT TURN HELD FOR MORE SPEECH (V2, owner order 2026-12-17: "too short" does not mean don't send, it means hold and wait for a
 * longer sentence). The lock could not judge a turn that scores as the caller's (`bareStopScore` or better) but is too short to be
 * sure; instead of dropping it, the gate keeps what the lock needs to judge it again WITH the next turn: its seconds of speech, its
 * best window, and its windows (which "That was me" teaches the voiceprint if nothing follows and the person claims it).
 * In memory only, gone with the stream. Pure: no clock, no words (the words wait in the stream's `HeldWords`).
 */

/** What stays in the answer when the lock says to hold the turn. */
export const SHORT_HOLD = 'hold' as const;

export interface HeldEvidence {
  /** Seconds of speech in the held turn (and the turns held with it). */
  readonly seconds: number;
  /** The best window score of them all. */
  readonly best: number;
  readonly embeds: readonly DroppedWindow[];
}

export class HeldShort {
  private held: HeldEvidence | undefined;

  /** The held evidence, or `undefined` when no short turn waits. */
  get evidence(): HeldEvidence | undefined {
    return this.held;
  }

  /** One more short turn waits: it adds to what is held. */
  hold(seconds: number, best: number, embeds: readonly DroppedWindow[]): void {
    const held = this.held;
    this.held = {
      seconds: (held?.seconds ?? 0) + seconds,
      best: Math.max(held?.best ?? -1, best),
      embeds: [...(held?.embeds ?? []), ...embeds],
    };
  }

  /** Nothing waits any more (the turn was joined and judged, or the stream ended). */
  clear(): void {
    this.held = undefined;
  }

  /** What was held, and nothing is held after. */
  take(): HeldEvidence | undefined {
    const held = this.held;
    this.held = undefined;
    return held;
  }
}
