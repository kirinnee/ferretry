import { loneWords, type VoiceTranscription, type VoiceTurn } from '../../../contract/index.ts';
import { LEAD_IN, SECOND } from './samples.ts';
import { joinHeld } from './turn-end.ts';

const wordsIn = (text: string): number => text.match(/[\p{L}\p{N}][\p{L}\p{N}'’]*/gu)?.length ?? 0;

/**
 * Two parts as one text. An engine ends what it is given with a full stop, also where the person only stopped to think; when it then
 * begins the next part with a small letter, it heard the sentence go on, and the stop goes.
 */
const carriedOn = (text: string, next: string): string =>
  joinHeld(/^\p{Ll}/u.test(next) ? text.replace(/\.$/u, '') : text, next);

/** "Ha ha", "ahhh", "S!": how an engine writes a laugh, a cough or a sneeze that it hears alone. Any other letter is an answer ("B"). */
const LAUGH = /^(?:(?:ha)+h?|a+h+|h+|s+)$/iu;
/** A part that is only a noise ("Oh.", "S!", "Ha ha."). Heard beside a sentence it would not have been written at all. */
const onlyNoise = (text: string): boolean =>
  (text.match(/[\p{L}\p{N}]+/gu) ?? []).every(word => LAUGH.test(word) || loneWords(word) === 'noise');

/** The words of the parts as one text. A cough between two sentences adds nothing; a take of nothing but such noises keeps them. */
function joined(texts: readonly string[]): string {
  const spoken = texts.filter(text => !onlyNoise(text));
  return (spoken.length > 0 ? spoken : texts.filter(text => wordsIn(text) > 0)).reduce(
    (all, next) => (all === '' ? next : carriedOn(all, next)),
    '',
  );
}

/** A part whose sound is over, and what the engine heard in it. */
interface Part {
  readonly samples: Float32Array;
  readonly heard: VoiceTranscription;
}

/** With this much voice in it (0.6 s, and the margin on either side) a part that comes back without a word was not heard; a cough is shorter. */
const SPOKEN = 0.6 * SECOND + 2 * LEAD_IN;
const unheard = (part: Part): boolean => part.samples.length >= SPOKEN && wordsIn(part.heard.text) === 0;

function glued(chunks: readonly Float32Array[]): Float32Array {
  const all = new Float32Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  return all;
}

/**
 * ONE TAKE, HEARD IN PARTS (a dictation, whose pauses are in it). Given "yes", four seconds of nothing and "stop" as one take, an engine
 * that decodes a take at its end loses the second word (24 of 60 recordings), and one that hears as it goes writes words nobody said
 * into the quiet. Given each spoken part alone, both hear it as well as they hear one word. So a long {@link quiet} ends the part that
 * is open: it is decoded there and then, while the person is still quiet, and what is pushed next is an engine's turn of its own. The
 * texts are put together. A take without a long quiet is one part, heard as before.
 *
 * Now and then (4 of 100 halves of a sentence) an engine answers nothing at all for words that were said. Such a part is heard once more
 * together with its neighbour, only the margins between them, and that counts when it brings more words than the two had.
 */
export class PartedTurn implements VoiceTurn {
  private open: Promise<VoiceTurn> | undefined;
  private pushed: Float32Array[] = [];
  /** The parts that are over, in order; each answer waits for the one before it. */
  private parts: Promise<readonly Part[]> = Promise.resolve([]);
  /** The words of those parts: as they were shown, then as they turned out to be. */
  private before = '';
  private shown = '';
  /** The engine's turns that have not answered yet. */
  private readonly asked = new Set<VoiceTurn>();
  private over = false;

  constructor(private readonly begin: () => Promise<VoiceTurn>) {}

  async push(samples: Float32Array): Promise<string | undefined> {
    this.open ??= this.begin();
    this.pushed.push(samples);
    const text = await (await this.open).push(samples);
    if (text === undefined) return undefined;
    this.shown = text;
    return joined([this.before, text]);
  }

  /** A long quiet has come after what was pushed. Said again in the same quiet it does nothing. */
  async quiet(): Promise<void> {
    if (this.open === undefined) return;
    const turn = await this.open;
    this.open = undefined;
    const samples = glued(this.pushed);
    this.pushed = [];
    this.before = joined([this.before, this.shown]);
    this.shown = '';
    const heard = this.answer(turn);
    const parts = this.parts.then(async before => await this.withPart(before, { samples, heard: await heard }));
    this.parts = parts;
    // A part that failed says so in `finish`, where somebody waits for it.
    heard.catch(() => undefined);
    parts.then(
      all => {
        if (this.parts === parts) this.before = joined(all.map(part => part.heard.text));
      },
      () => undefined,
    );
  }

  async finish(): Promise<VoiceTranscription> {
    await this.quiet();
    const parts = await this.parts;
    const only = parts.length === 1 ? parts[0] : undefined;
    if (only !== undefined) return only.heard;
    const decodeMs = parts.reduce((sum, part) => sum + part.heard.decodeMs, 0);
    const audioMs = (parts.reduce((sum, part) => sum + part.samples.length, 0) / SECOND) * 1000;
    return { text: joined(parts.map(part => part.heard.text)), decodeMs, realTimeFactor: decodeMs / (audioMs || 1) };
  }

  cancel(): void {
    this.over = true;
    for (const turn of this.asked) turn.cancel();
    void this.open?.then(
      turn => turn.cancel(),
      () => undefined,
    );
  }

  private async answer(turn: VoiceTurn): Promise<VoiceTranscription> {
    this.asked.add(turn);
    try {
      return await turn.finish();
    } finally {
      this.asked.delete(turn);
    }
  }

  /** The parts so far with the next one, which is made one with the part before it when only that brings the words of either. */
  private async withPart(before: readonly Part[], part: Part): Promise<readonly Part[]> {
    const last = before.at(-1);
    if (last === undefined || this.over || !(unheard(last) || unheard(part))) return [...before, part];
    const samples = glued([last.samples, part.samples]);
    const turn = await this.begin();
    this.asked.add(turn);
    if (this.over) turn.cancel(); // given up while it waited for the engine
    await turn.push(samples);
    const heard = await this.answer(turn);
    return wordsIn(heard.text) > wordsIn(last.heard.text) + wordsIn(part.heard.text)
      ? [...before.slice(0, -1), { samples, heard }]
      : [...before, part];
  }
}
