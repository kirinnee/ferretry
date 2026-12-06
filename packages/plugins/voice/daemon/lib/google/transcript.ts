import type { GoogleSegment } from './port.ts';
import { joinSlice, trimGuess } from './seams.ts';

/**
 * THE WORDS OF ONE TURN, built from what the transcriber answers call by call. It listens in 5 s windows that advance about
 * 1.25 s a step; each step answers the words it SETTLED (`final`: a slice of the turn, never answered again) and one DRAFT for
 * everything after them (`final: false`), which the next step replaces whole. So the turn so far is every settled slice in
 * the order it came, then the latest draft; a call that answers nothing leaves the draft as it was. The slices are joined by
 * {@link joinSlice}, which drops the words a new window repeats from the end of the one before.
 */
export class Transcript {
  private settled = '';
  private draft = '';
  private shown = '';

  /** Takes one call's answer. */
  take(segments: readonly GoogleSegment[]): void {
    if (segments.length === 0) return;
    const drafts: string[] = [];
    for (const segment of segments) {
      const text = segment.text.trim();
      if (text === '') continue;
      if (segment.final) this.settled = joinSlice(this.settled, text);
      else drafts.push(text);
    }
    this.draft = drafts.join(' ');
  }

  /** Every word so far, settled then draft. */
  get words(): string {
    return this.draft === '' ? this.settled : joinSlice(this.settled, this.draft);
  }

  /** The turn's text once it is over: every word, without what the model guessed after the person stopped. */
  get text(): string {
    return trimGuess(this.words);
  }

  /** The words so far when they are not what was last handed out here, else `undefined`: the interim words of a push. */
  changed(): string | undefined {
    const now = this.words;
    if (now === this.shown) return undefined;
    this.shown = now;
    return now;
  }
}
