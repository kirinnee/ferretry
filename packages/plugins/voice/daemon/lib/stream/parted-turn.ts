import type { VoiceTranscription, VoiceTurn } from '../../../contract/index.ts';
import { joinHeld } from './turn-end.ts';

/**
 * Two parts as one text. An engine ends what it is given with a full stop, also where the person only stopped to think; when it then
 * begins the next part with a small letter, it heard the sentence go on, and the stop goes.
 */
const carriedOn = (text: string, next: string): string =>
  joinHeld(/^\p{Ll}/u.test(next) ? text.replace(/\.$/u, '') : text, next);

/** The words of the parts as one text; a part that is only a noise written as punctuation adds nothing. */
const joined = (texts: readonly string[]): string =>
  texts.filter(text => /[\p{L}\p{N}]/u.test(text)).reduce((all, next) => (all === '' ? next : carriedOn(all, next)), '');

/** A part whose sound is over: the engine's turn (with its sound) until it has answered, and its words as they were shown until then. */
interface EndedPart {
  turn: VoiceTurn | undefined;
  readonly heard: Promise<VoiceTranscription>;
  shown: string;
}

/**
 * ONE TAKE, HEARD IN PARTS (a dictation, whose pauses are in it). Given "yes", four seconds of nothing and "stop" as one take, an engine
 * that decodes a take at its end loses the second word (24 of 60 recordings), and one that hears as it goes writes words nobody said
 * into the quiet. Given each spoken part alone, both hear it as well as they hear one word. So a long {@link quiet} ends the part that
 * is open: it is decoded there and then, while the person is still quiet, and what is pushed next is an engine's turn of its own. The
 * texts are put together. A take without a long quiet is one part, heard as before.
 */
export class PartedTurn implements VoiceTurn {
  private readonly ended: EndedPart[] = [];
  private open: Promise<VoiceTurn> | undefined;
  private shown = '';

  constructor(private readonly begin: () => Promise<VoiceTurn>) {}

  async push(samples: Float32Array): Promise<string | undefined> {
    this.open ??= this.begin();
    const text = await (await this.open).push(samples);
    if (text === undefined) return undefined;
    this.shown = text;
    return joined([...this.ended.map(part => part.shown), text]);
  }

  /** A long quiet has come after what was pushed. Said again in the same quiet it does nothing. */
  async quiet(): Promise<void> {
    if (this.open === undefined) return;
    const turn = await this.open;
    this.open = undefined;
    const part: EndedPart = { turn, heard: turn.finish(), shown: this.shown };
    this.ended.push(part);
    this.shown = '';
    // The words shown give way to what they turned out to be. A part that failed says so in `finish`, where somebody waits for it.
    part.heard.then(
      whole => {
        part.shown = whole.text;
        part.turn = undefined;
      },
      () => undefined,
    );
  }

  async finish(): Promise<VoiceTranscription> {
    await this.quiet();
    const parts = await Promise.all(this.ended.map(part => part.heard));
    const only = parts.length === 1 ? parts[0] : undefined;
    if (only !== undefined) return only;
    const decodeMs = parts.reduce((sum, part) => sum + part.decodeMs, 0);
    const audioMs = parts.reduce((sum, part) => sum + part.decodeMs / (part.realTimeFactor || 1), 0);
    return { text: joined(parts.map(part => part.text)), decodeMs, realTimeFactor: decodeMs / (audioMs || 1) };
  }

  cancel(): void {
    for (const part of this.ended) part.turn?.cancel();
    void this.open?.then(
      turn => turn.cancel(),
      () => undefined,
    );
  }
}
