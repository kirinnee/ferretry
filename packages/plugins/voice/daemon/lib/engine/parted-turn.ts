import type { TurnDecode, VoiceTranscription, VoiceTurn } from '../../../contract/index.ts';
import { joinHeld } from '../stream/turn-end.ts';

/** The words of the parts as one text; a part that is only a noise written as punctuation adds nothing. */
const joined = (texts: readonly string[]): string =>
  texts.filter(text => /[\p{L}\p{N}]/u.test(text)).reduce((all, next) => (all === '' ? next : joinHeld(all, next)), '');

/** A part whose sound is over: its words as they were shown, until the engine has said what they are. */
interface EndedPart {
  readonly turn: VoiceTurn;
  readonly heard: Promise<VoiceTranscription>;
  shown: string;
}

/**
 * ONE TURN, HEARD IN PARTS, for an engine that decodes a whole take at its end. Given "yes", four seconds of nothing and "stop" as one
 * take, that engine loses the second word (24 of 60 recordings) or writes words nobody said; given each spoken part alone it hears both
 * (1 of 60 lost). So a long {@link quiet} ends the part that is open: it is decoded there and then, while the person is still quiet, and
 * what is pushed next is a part of its own. The texts are put together. A turn that is told of no quiet is one part, heard as before.
 */
export class PartedTurn implements VoiceTurn {
  private readonly ended: EndedPart[] = [];
  private open: VoiceTurn | undefined;
  private shown = '';

  constructor(private readonly begin: () => VoiceTurn) {}

  /** The first part's times are the turn's own; a later part's are not, and nobody who tells a turn of its quiets reads them. */
  get decoded(): TurnDecode | undefined {
    return this.ended.length === 0 ? this.open?.decoded : undefined;
  }

  async push(samples: Float32Array): Promise<string | undefined> {
    this.open ??= this.begin();
    const text = await this.open.push(samples);
    if (text === undefined) return undefined;
    this.shown = text;
    return joined([...this.ended.map(part => part.shown), text]);
  }

  quiet(): void {
    const turn = this.open;
    if (turn === undefined) return;
    this.open = undefined;
    const part: EndedPart = { turn, heard: turn.finish(), shown: this.shown };
    this.ended.push(part);
    this.shown = '';
    // The words shown give way to what they turned out to be. A part that failed says so in `finish`, where somebody waits for it.
    part.heard.then(
      whole => {
        part.shown = whole.text;
      },
      () => undefined,
    );
  }

  async finish(): Promise<VoiceTranscription> {
    if (this.ended.length === 0) this.open ??= this.begin();
    this.quiet();
    const parts = await Promise.all(this.ended.map(part => part.heard));
    const only = parts.length === 1 ? parts[0] : undefined;
    if (only !== undefined) return only;
    const decodeMs = parts.reduce((sum, part) => sum + part.decodeMs, 0);
    const audioMs = parts.reduce((sum, part) => sum + part.decodeMs / (part.realTimeFactor || 1), 0);
    return { text: joined(parts.map(part => part.text)), decodeMs, realTimeFactor: decodeMs / (audioMs || 1) };
  }

  cancel(): void {
    for (const part of this.ended) part.turn.cancel();
    this.open?.cancel();
  }
}
