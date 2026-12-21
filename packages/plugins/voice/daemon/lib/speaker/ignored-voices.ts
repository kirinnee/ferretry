import { cosine, normalised, weightedMean } from './vectors.ts';

/**
 * THE VOICES THE PERSON SAID TO IGNORE ("Ignore them"), kept by the lock: a voice here is dropped as before but never asks who it is again
 * (the final speaker-lock review, P2-1). Pure, in memory, one mean voice per answer. A window is "that voice" when it scores `bar` or more
 * to one of them; a TURN of it counts for nothing toward asking too, whatever one stray window of another voice says beside it.
 */

/** A heard window: its voice and the seconds of audio it stands for. */
interface Heard {
  readonly embedding: Float32Array;
  readonly seconds: number;
}

export class IgnoredVoices {
  private voices: Float32Array[] = [];

  /** The person said to ignore the voice of `sample` (its mean, nothing when it is empty); the newest `max` voices stay. */
  add(sample: readonly Heard[], max: number): void {
    const unit = weightedMean(sample.map(each => ({ vector: each.embedding, weight: each.seconds })));
    if (unit !== undefined) this.voices = [...this.voices, normalised(unit)].slice(-max);
  }

  /** Whether any voice is ignored. */
  get any(): boolean {
    return this.voices.length > 0;
  }

  /** Whether this window is of an ignored voice. */
  covers(window: Heard, bar: number): boolean {
    return this.voices.some(voice => cosine(voice, window.embedding) >= bar);
  }

  /**
   * Whether a turn is an ignored voice's: it holds that voice and under `enough` seconds of any other (one stray window beside it is no
   * one new). A turn with no ignored voice in it is never one.
   */
  only(windows: readonly Heard[], bar: number, enough: number): boolean {
    const rest = windows.filter(each => !this.covers(each, bar));
    return rest.length < windows.length && rest.reduce((sum, each) => sum + each.seconds, 0) < enough;
  }
}
