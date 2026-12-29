import { z } from 'zod';
import { SPEAK_FRAME_BYTES, SPEAK_ID_MAX, StreamProtocolError } from './stream.ts';

/**
 * The voice stream's TEXT frames after the start record (`stream.ts` owns the binary units and the start): a line for the machine
 * to speak, "stop speaking" (with where the person's ears were) and "do not speak that line". Every one is the same fixed size.
 */

const encoder = new TextEncoder();

/** One line for the machine to speak: the browser's id for it (it counts up from 0) and its words. */
export const SpeakFrameSchema = z.strictObject({
  t: z.literal('speak'),
  id: z.number().int().nonnegative().max(SPEAK_ID_MAX),
  text: z.string().min(1),
});
export type SpeakFrame = z.infer<typeof SpeakFrameSchema>;

const byteLength = (text: string): number => encoder.encode(text).byteLength;

/**
 * One `speak` text frame: JSON, then spaces up to exactly {@link SPEAK_FRAME_BYTES}, so the machine's relay sees one size
 * for every line. JSON ignores trailing white space, so the frame still parses as the plain record it is.
 */
export function encodeSpeakFrame(frame: SpeakFrame): string {
  const json = JSON.stringify(SpeakFrameSchema.parse(frame));
  const used = byteLength(json);
  if (used > SPEAK_FRAME_BYTES) throw new StreamProtocolError('a speak frame does not fit its size');
  return json + ' '.repeat(SPEAK_FRAME_BYTES - used);
}

export function decodeSpeakFrame(text: string): SpeakFrame {
  if (byteLength(text) !== SPEAK_FRAME_BYTES) throw new StreamProtocolError('a speak frame is the wrong size');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new StreamProtocolError('a speak frame is not valid JSON');
  }
  const frame = SpeakFrameSchema.safeParse(parsed);
  if (!frame.success) throw new StreamProtocolError('a speak frame is not one the stream defines');
  return frame.data;
}

/**
 * WHERE THE PERSON'S EARS WERE when a reply was cut off (V2): line `id` had played `samples` samples (16 kHz) of its sound, and
 * every line before it had played whole. The device is the only one that knows, so it says; the machine, which knows each
 * line's words and how long each piece of it is, turns that into the words heard. Numbers only, never audio, never words.
 */
export const SampleCutSchema = z.strictObject({
  id: z.number().int().nonnegative().max(SPEAK_ID_MAX),
  samples: z.number().int().nonnegative(),
});
export type SampleCut = z.infer<typeof SampleCutSchema>;

/**
 * The note quotes only the last {@link NOTE_HEARD_WORDS} words heard (the ferret has its own reply, so what was not heard is implied: round 10, a cut note
 * of about a fifth of its old size). Up to {@link NOTE_UNHEARD_WORDS} words not heard are still kept, only to know the reply was cut (nothing is sent when all of it was heard).
 * One more heard word than the note quotes is kept, so the note can say there was more.
 */
export const NOTE_HEARD_WORDS = 6;
export const NOTE_UNHEARD_WORDS = 30;

/**
 * THE SAME POSITION IN WORDS (V4), for a reply the DEVICE spoke in its own voice: the machine never made that sound, so it
 * cannot count samples; the device knows which words it said before the cut and says them. `heard` is the last words said,
 * `notHeard` the first words that were not. Words only, capped to the wire frame by {@link speechCutOfWords}.
 */
export const TextCutSchema = z.strictObject({
  heard: z.string().max(SPEAK_FRAME_BYTES),
  notHeard: z.string().max(SPEAK_FRAME_BYTES),
});
export type TextCut = z.infer<typeof TextCutSchema>;

/** Where the person's ears were: in samples of the machine's own sound, or in the words the device itself said. */
export const SpeechCutSchema = z.union([SampleCutSchema, TextCutSchema]);
export type SpeechCut = z.infer<typeof SpeechCutSchema>;

/**
 * The note that tells the ferret where its reply was cut off, `[cut after: "…last words heard"]`: the shape `instructions/voice.md` teaches, read back by Conversation's `readVoiceMessage`. The machine builds it
 * from either kind of cut, and a device that sends the person's words itself (the phone's own engine) builds the same note.
 */
export function noteText(heard: readonly string[]): string {
  const tail = heard.slice(-NOTE_HEARD_WORDS);
  if (tail.length === 0) return '[cut after: nothing]';
  const before = heard.length > NOTE_HEARD_WORDS ? '…' : '';
  return `[cut after: "${before}${tail.join(' ').replaceAll('"', "'")}"]`;
}

/** The bytes the two quoted strings of a text cut may use inside a frame (the rest is the frame's own JSON). */
const CUT_TEXT_BYTES = SPEAK_FRAME_BYTES - 80;
/** One word is never longer than this, so a run of long words cannot leave a frame with nothing quotable. */
const clipWord = (word: string): string => word.slice(0, 48);

/**
 * The text cut for the words said (`heard`, in order) and the words not said (`notHeard`): the newest words heard and the
 * first words not heard, as many as the note quotes and as fit one frame (the far ends are dropped first). `undefined` when
 * every word was said, because then the person was not cut off.
 */
export function speechCutOfWords(heard: readonly string[], notHeard: readonly string[]): TextCut | undefined {
  if (notHeard.length === 0) return undefined;
  let said = heard.slice(-(NOTE_HEARD_WORDS + 1)).map(clipWord);
  let unsaid = notHeard.slice(0, NOTE_UNHEARD_WORDS + 1).map(clipWord);
  const size = (): number => byteLength(JSON.stringify(said.join(' '))) + byteLength(JSON.stringify(unsaid.join(' ')));
  while (size() > CUT_TEXT_BYTES && (said.length > 0 || unsaid.length > 1)) {
    if (unsaid.length > 1 && unsaid.length >= said.length) unsaid = unsaid.slice(0, -1);
    else if (said.length > 0) said = said.slice(1);
  }
  return { heard: said.join(' '), notHeard: unsaid.join(' ') };
}

/**
 * BARGE-IN (unit 7): the person talked over the reply. The browser stops its own sound at once, and this tells the machine
 * to drop every line it has not yet spoken and to throw away the one it is making, so a long reply is not made and sent to
 * a device that has already stopped listening. It is a text frame of the same fixed size as a `speak` frame, so a relay
 * sees the same thing whichever it is.
 *
 * A hush that carries `cut` is the PERSON stopping the reply (talking over it, or "stop"): the machine then tells the ferret what
 * was heard and what was not (`daemon/lib/stream/said.ts`). Without `cut` it is only a reading being replaced, and nothing is told.
 * `turn` names the person's spoken turn whose words cut it (a "Stop." the page judged theirs, not the reply's own heard back): only
 * that cut, never a later tap's, tells the ferret to stop and wait.
 */
export const HushFrameSchema = z.strictObject({
  t: z.literal('hush'),
  cut: SpeechCutSchema.optional(),
  turn: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
});
export type HushFrame = z.infer<typeof HushFrameSchema>;

export function encodeHushFrame(cut?: SpeechCut, turn?: number): string {
  const json = JSON.stringify(
    HushFrameSchema.parse({
      t: 'hush',
      ...(cut === undefined ? {} : { cut }),
      ...(turn === undefined ? {} : { turn }),
    }),
  );
  const used = byteLength(json);
  if (used > SPEAK_FRAME_BYTES) throw new StreamProtocolError('a hush frame does not fit its size');
  return json + ' '.repeat(SPEAK_FRAME_BYTES - used);
}

/**
 * "Do not speak this line": a progress line that a newer one has outdated while it still waits. A line the machine already
 * began to send is not taken back (the person has heard its start); one it has not is dropped, made or not. Same fixed size
 * as every other text frame.
 */
export const DropFrameSchema = z.strictObject({
  t: z.literal('drop'),
  id: z.number().int().nonnegative().max(SPEAK_ID_MAX),
});
export type DropFrame = z.infer<typeof DropFrameSchema>;

export function encodeDropFrame(id: number): string {
  const json = JSON.stringify(DropFrameSchema.parse({ t: 'drop', id }));
  return json + ' '.repeat(SPEAK_FRAME_BYTES - byteLength(json));
}

/**
 * WHAT THE PERSON HEARD, IN NUMBERS (the line of counts at the end of a call, `daemon/lib/stream/call-counts.ts`): the page counts the
 * holes in the reply as IT plays it, by the time of playing on its own audio clock, because the machine sends sound up to two seconds
 * ahead and so can only see when a unit left, never when the person heard a hole. Every figure is a total since the stream opened, so a
 * later frame replaces an earlier one and a lost one costs nothing. Counts and milliseconds only: no line, no word, no id of a line.
 *
 * `gaps` are holes INSIDE a line (the voice was late between two of its pieces), `pauses` the holes BETWEEN two lines (the next line
 * was not ready), each with the sum in ms; `longestGapMs` is the longest hole inside a line. `unseen` is how many pieces of sound were
 * scheduled while the page's output was not running (a phone that sleeps): with any, the page did not hear the call whole, so the
 * machine says "not known" and never 0.
 */
export const PlayedFrameSchema = z.strictObject({
  t: z.literal('played'),
  gaps: z.number().int().nonnegative().max(1_000_000),
  longestGapMs: z.number().int().nonnegative().max(86_400_000),
  gapMs: z.number().int().nonnegative().max(86_400_000),
  pauses: z.number().int().nonnegative().max(1_000_000),
  pauseMs: z.number().int().nonnegative().max(86_400_000),
  unseen: z.number().int().nonnegative().max(1_000_000),
});
export type PlayedFrame = z.infer<typeof PlayedFrameSchema>;

/** The numbers a `played` frame carries, without its tag. */
export type PlayedCounts = Omit<PlayedFrame, 't'>;

/** One `played` text frame, the same fixed size as every other. */
export function encodePlayedFrame(counts: PlayedCounts): string {
  const json = JSON.stringify(PlayedFrameSchema.parse({ t: 'played', ...counts }));
  return json + ' '.repeat(SPEAK_FRAME_BYTES - byteLength(json));
}

const LineFrameSchema = z.discriminatedUnion('t', [
  SpeakFrameSchema,
  HushFrameSchema,
  DropFrameSchema,
  PlayedFrameSchema,
]);

/** What a text frame after the start record can be: a line to speak, "stop speaking", "do not speak that line", or what was heard. */
export function decodeLineFrame(text: string): SpeakFrame | HushFrame | DropFrame | PlayedFrame {
  if (byteLength(text) !== SPEAK_FRAME_BYTES) throw new StreamProtocolError('a speak frame is the wrong size');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new StreamProtocolError('a speak frame is not valid JSON');
  }
  const frame = LineFrameSchema.safeParse(parsed);
  if (!frame.success) throw new StreamProtocolError('a speak frame is not one the stream defines');
  return frame.data;
}

/**
 * Cuts a line into pieces that each fit one frame, at a space where it can. A `<voice>` line is one to three plain
 * sentences, so this is rare; a line that does not fit is spoken in pieces, in order, under one id each.
 */
export function fitSpeakText(text: string): string[] {
  const pieces: string[] = [];
  let rest = text.trim().replace(/\s+/gu, ' ');
  const fits = (candidate: string): boolean => {
    try {
      encodeSpeakFrame({ t: 'speak', id: SPEAK_ID_MAX, text: candidate });
      return true;
    } catch {
      return false;
    }
  };
  while (rest.length > 0) {
    if (fits(rest)) {
      pieces.push(rest);
      break;
    }
    let low = 1;
    let high = rest.length;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (fits(rest.slice(0, middle))) low = middle;
      else high = middle - 1;
    }
    let cut = low;
    const space = rest.lastIndexOf(' ', cut);
    if (space > cut / 2) cut = space;
    // Never cut a surrogate pair in half.
    const edge = rest.charCodeAt(cut - 1);
    if (cut > 1 && edge >= 0xd800 && edge <= 0xdbff) cut -= 1;
    pieces.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  return pieces.filter(piece => piece.length > 0);
}
