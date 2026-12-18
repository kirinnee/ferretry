import { type ClaimOutcome, SPEAKER_CLAIM_KEPT } from '../../../contract/speaker.ts';

/**
 * THE TURNS THE LOCK DROPPED, kept for "That was me": the last {@link SPEAKER_CLAIM_KEPT} of them, their final words and the
 * embeddings of their windows. IN MEMORY ONLY: nothing here is written anywhere, and the stream drops this object when it ends.
 * Nothing here logs a word or a vector.
 *
 * A turn is claimed once: while its send is in flight a repeat sends nothing, and once it is sent a repeat settles the same
 * `sent` outcome again (one message however many taps or replays). A send that failed leaves the turn claimable.
 */

/** A window of a dropped turn: its voice and the seconds of new audio it stands for. */
export interface DroppedWindow {
  readonly embedding: Float32Array;
  readonly seconds: number;
}

interface Entry {
  readonly turn: number;
  readonly words: string;
  readonly windows: readonly DroppedWindow[];
  state: 'open' | 'sending' | { readonly sent: ClaimOutcome };
}

/** What a claim finds. */
export type Claim =
  | { readonly kind: 'send'; readonly words: string }
  /** Already claimed: the sent outcome to settle again, or none while the first send is still in flight. */
  | { readonly kind: 'repeat'; readonly outcome?: ClaimOutcome }
  | { readonly kind: 'expired' };

export class DroppedTurns {
  private entries: Entry[] = [];

  /** The lock dropped `turn` (its final `words`, and its windows). Only the newest few stay. */
  keep(turn: number, words: string, windows: readonly DroppedWindow[]): void {
    const entry: Entry = { turn, words, windows, state: 'open' };
    this.entries = [...this.entries.filter(each => each.turn !== turn), entry].slice(-SPEAKER_CLAIM_KEPT);
  }

  /** Takes the claim on `turn`: a first claim is marked as sending (so a second sends nothing until it settles). */
  claim(turn: number): Claim {
    const entry = this.entries.find(each => each.turn === turn);
    if (entry === undefined) return { kind: 'expired' };
    if (entry.state === 'sending') return { kind: 'repeat' };
    if (entry.state !== 'open') return { kind: 'repeat', outcome: entry.state.sent };
    entry.state = 'sending';
    return { kind: 'send', words: entry.words };
  }

  /** The claimed turn went: a repeat answers this same outcome again. Returns the turn's windows, which the voiceprint now learns from. */
  sent(turn: number, outcome: ClaimOutcome): readonly DroppedWindow[] {
    const entry = this.entries.find(each => each.turn === turn);
    if (entry === undefined) return [];
    entry.state = { sent: outcome };
    return entry.windows;
  }

  /** The send failed: the turn may be claimed again. */
  failed(turn: number): void {
    const entry = this.entries.find(each => each.turn === turn);
    if (entry !== undefined) entry.state = 'open';
  }

  /** How many turns are held (a test reads it; nothing else does). */
  get size(): number {
    return this.entries.length;
  }

  /** The stream is over. */
  clear(): void {
    this.entries = [];
  }
}
