import type { Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { KEPT_WORDS_MAX_BYTES, TURN_MAX_MS, UNIT_MS, type VoiceTurn, utf8Bytes } from '../../../contract/index.ts';
import { MIN_SPEECH_MS } from '../engine/spans.ts';
import { StreamTimeout } from './refusals.ts';
import { SECOND } from './samples.ts';

const FINAL_BASE_MS = 5_000;

/**
 * The rest of the audio and the end of the turn, within a budget. A turn that does not answer in time is GIVEN UP, not left
 * running: its stream is freed at once (the engine ends what is stuck), so the next turn is not made to wait behind it.
 */
export async function decodeWithin(
  deps: {
    readonly clock: Pick<Clock, 'after'>;
    readonly stream: () => Promise<VoiceTurn>;
    readonly giveUp: () => void;
  },
  audio: Float32Array,
  turnSamples: number,
): Promise<{ readonly text: string }> {
  let timer: (() => void) | undefined;
  const budget = FINAL_BASE_MS + ((turnSamples / SECOND) * 1000) / 2;
  const late = new Promise<never>((_, reject) => {
    timer = deps.clock.after(milliseconds(budget), () => reject(new StreamTimeout()));
  });
  const work = (async () => {
    const turn = await deps.stream();
    if (audio.length > 0) await turn.push(audio);
    return await turn.finish();
  })();
  // A late failure of work that was given up is not news.
  work.catch(() => undefined);
  try {
    return await Promise.race([work, late]);
  } catch (error) {
    if (error instanceof StreamTimeout) deps.giveUp();
    throw error;
  } finally {
    timer?.();
  }
}

/** How far past the held words' deadline a voice may begin and still be their continuation (the speech scan sees a voice late). */
const HOLD_SLACK_MS = 500;

/**
 * How long past the deadline the held words wait for the detector to show a voice that began just before it: the detector reports
 * a span only after {@link MIN_SPEECH_MS} of speech, and the last unit of it arrives one unit later. The 3 s onset deadline stays.
 */
const DETECT_WINDOW_MS = MIN_SPEECH_MS + UNIT_MS;

/**
 * How much further than when the words were held the phone's sound may fall behind the machine's clock while they wait. The hold
 * is measured on the phone's sound, so a phone that dropped sound before the pause still gets the whole hold; a phone whose sound
 * then stops keeping up (a trickle, a stall) cannot stretch it: on the machine's clock it ends at most this much past the hold.
 */
const HOLD_FALL_BEHIND_MS = 400;

/** Whether a voice that began at `onsetMs` (stream clock) is too late to join words held until `deadlineMs` (none: never). */
export const startsAfter = (onsetMs: number, deadlineMs: number | undefined): boolean =>
  deadlineMs !== undefined && onsetMs > deadlineMs + HOLD_SLACK_MS;

/** A turn, or a chain of held turns, this long is sent whatever its last word is. */
export const TURN_MAX_SAMPLES = (TURN_MAX_MS / 1000) * SECOND;

/**
 * WHEN A TURN HAS NOT ENDED YET: the words the person stopped on read as unfinished ("Our budget for dinner is"), so voice mode
 * holds them and keeps listening instead of sending half a sentence. Pure text rules, no audio and no I/O.
 *
 * A missing end mark is deliberately NOT a signal: the Google engine and the unit rig write unpunctuated words, and it would hold
 * every turn there. A `?` or `!` at the end IS: it closes the sentence whatever the last word is ("What room did you leave the
 * charger in?"). A full stop is NOT: Google's `trimGuess` closes a turn with one after cutting the model's guessed words, and
 * those are the very turns the person stopped in the middle of ("Our budget for dinner is."), so counting it would switch the
 * hold off there. `...` and `…` stay open.
 */

/**
 * Last words that leave a sentence open: articles, prepositions, conjunctions, auxiliaries, subject pronouns and fillers.
 * `it`, `this` and `that` are NOT here: they end finished sentences ("merge it?", "do this.", "fix that."); nor are `there`,
 * `now`, `please` and `ok`.
 */
const DANGLING: ReadonlySet<string> = new Set([
  ...['a', 'an', 'the', 'my', 'your', 'our', 'their', 'his', 'her', 'its', 'some', 'any', 'every'],
  ...['to', 'for', 'of', 'in', 'on', 'at', 'with', 'from', 'into', 'onto', 'about', 'by', 'as', 'than', 'like', 'via'],
  ...['and', 'but', 'or', 'nor', 'so', 'because', 'if', 'when', 'while', 'whereas', 'although', 'though', 'unless'],
  ...['until', 'since', 'whether', 'then', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'am', 'will', 'would'],
  ...['can', 'could', 'should', 'shall', 'may', 'might', 'must', 'have', 'has', 'had', 'do', 'does', 'did'],
  ...['i', 'we', 'you', 'they', 'he', 'she', 'um', 'uh', 'er', 'erm', 'hmm'],
]);

const OPEN_MARK = /(?:[,;:\-–—…]|\.\.\.)$/u;

/** A question or exclamation mark, possibly followed by closing quotes or brackets: the sentence is over. Not after an ellipsis ("send it to the…?" trails off). */
const END_MARK = /(?<!(?:…|\.\.\.)[?!]*)[?!][\p{Pf}\p{Pe}"']*$/u;

/** Whether these words read as stopped in the middle: a trailing comma, dash or ellipsis, or a last word that needs a next one (unless `?`/`!` ends them). */
export function looksUnfinished(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed === '') return false;
  if (OPEN_MARK.test(trimmed)) return true;
  if (END_MARK.test(trimmed)) return false;
  const last = trimmed.split(/\s+/u).at(-1) ?? '';
  const word = last.toLowerCase().replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}']+$/gu, '');
  return DANGLING.has(word);
}

/** The held words and the words that carried on, as one message. The decoder capitalises each take, so a continuation is lower-cased. */
export function joinHeld(held: string, next: string): string {
  const open = !/[.?!]$/u.test(held.trim());
  const keepCase = /^I(?:\s|')/u.test(next);
  const tail = open && !keepCase ? next.replace(/^\p{Lu}/u, letter => letter.toLowerCase()) : next;
  return `${held} ${tail}`;
}

/**
 * The words that have not gone yet (chat only), from the moment the person stops on an unfinished sentence until a send takes
 * them: ONE transcript, so a close can never lose it and a proof failure can never keep it twice.
 *  - WAITING: unfinished words, waiting for the person to carry on. `speechEndMs` is on the STREAM clock, not the sample clock:
 *    samples are dropped and shifted by every scan, and the hold is a wall-clock wait that must not move with them. `heard` is
 *    the length of the speech in the chain so far (samples), so a chain never outgrows `TURN_MAX_MS`.
 *  - PROVING: the words are final and wait for the phone's fresh nonce. They stay here until the proof succeeds (delivery takes
 *    over) so that a close, End or a failed proof still finds them: {@link take} is what keeps them, once.
 */
export class HeldWords {
  private held: { text: string; turn: number; speechEndMs: number; heard: number; behindMs: number } | undefined;
  private proving: { text: string; turn: number } | undefined;

  /** Whether unfinished words are waiting for the person to carry on. */
  get active(): boolean {
    return this.held !== undefined;
  }

  /** The held words with what came next, as one message (just `text` when nothing is held). */
  join(text: string): string {
    return this.held === undefined ? text : joinHeld(this.held.text, text);
  }

  /** Whether these words (the held ones joined with a new take of `heard` more samples) are to be held again. */
  holds(words: string, heard: number, ending: { readonly muted: boolean; readonly capped: boolean }): boolean {
    const total = (this.held?.heard ?? 0) + heard;
    // A chain too long to be kept if the stream closed is sent instead of held further: it must never be only half-kept.
    if (utf8Bytes(words) > KEPT_WORDS_MAX_BYTES) return false;
    return !ending.muted && !ending.capped && total < TURN_MAX_SAMPLES && looksUnfinished(words);
  }

  /** `behindMs`: how far the phone's sound was behind the machine's clock when the words were held. */
  hold(text: string, turn: number, speechEndMs: number, heard: number, behindMs: number): void {
    this.held = { text, turn, speechEndMs, heard: (this.held?.heard ?? 0) + heard, behindMs: Math.max(0, behindMs) };
  }

  /**
   * Where the hold has got to: the phone's sound (`heardMs`), but never further behind the machine's clock (`nowMs`) than it was
   * when the words were held plus {@link HOLD_FALL_BEHIND_MS}, so sound that trickles in cannot hold the words longer than that.
   */
  clock(heardMs: number, nowMs: number): number {
    return this.held === undefined ? heardMs : Math.max(heardMs, nowMs - this.held.behindMs - HOLD_FALL_BEHIND_MS);
  }

  /** The waiting words, still held. */
  waiting(): { readonly text: string; readonly turn: number } | undefined {
    return this.held;
  }

  /** The words go to the proof: they are no longer waiting for speech, but they are still not sent (see {@link take}). */
  prove(text: string, turn: number): void {
    this.held = undefined;
    this.proving = { text, turn };
  }

  /** When the waiting words have waited their `holdMs` since the speech ended (stream clock); `undefined` when none wait. */
  deadline(holdMs: number): number | undefined {
    return this.held === undefined ? undefined : this.held.speechEndMs + holdMs;
  }

  /** Whether the held words may go, the detection window past their deadline included (or the person muted). */
  settled(nowMs: number, holdMs: number, muted: boolean): boolean {
    return this.held !== undefined && (muted || nowMs - this.held.speechEndMs >= holdMs + DETECT_WINDOW_MS);
  }

  /** Whether the held words have waited their `holdMs` since the speech ended, or the person muted: they go as they are. */
  due(nowMs: number, holdMs: number, muted: boolean): boolean {
    return this.held !== undefined && (muted || nowMs - this.held.speechEndMs >= holdMs);
  }

  /** The one transcript that has not gone (waiting or proving), and nothing is held any more: whoever takes it keeps or sends it. */
  take(): { readonly text: string; readonly turn: number } | undefined {
    const words = this.proving ?? this.held;
    this.held = undefined;
    this.proving = undefined;
    return words;
  }
}
