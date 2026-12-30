import { isStopWordOnly, KEPT_WORDS_MAX_BYTES, TURN_MAX_MS, UNIT_MS, utf8Bytes } from '../../../contract/index.ts';
import { MIN_SPEECH_MS } from '../engine/spans.ts';
import { SECOND } from './samples.ts';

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

/** An ellipsis at the end of held words: the engine's sign that the sentence went on. Where it does go on, the sign has done its work. */
const TRAILS_OFF = /\s*(?:\.\.\.|…)$/u;

/** The held words and the words that carried on, as one message. The decoder capitalises each take, so a continuation is lower-cased. */
export function joinHeld(waiting: string, next: string): string {
  const held = waiting.replace(TRAILS_OFF, '');
  const open = !/[.?!]$/u.test(held.trim());
  const keepCase = /^I(?:\s|')/u.test(next);
  const tail = open && !keepCase ? next.replace(/^\p{Lu}/u, letter => letter.toLowerCase()) : next;
  return `${held} ${tail}`;
}

/**
 * The words that have not gone yet (chat only), from the moment the person stops on an unfinished sentence until a send takes
 * them: ONE transcript, so a close can never lose it and a proof failure can never keep it twice.
 *  - WAITING: unfinished words, waiting for the person to carry on. A `short` wait (V2) is words the speaker lock could not judge
 *    (too short to tell), or only a noise (`lone-turns.ts`): they are NEVER sent from here, only joined to the next turn that the lock lets through, else dropped
 *    when the wait ends. `speechEndMs` is on the STREAM clock, not the sample clock:
 *    samples are dropped and shifted by every scan, and the hold is a wall-clock wait that must not move with them. `heard` is
 *    the length of the speech in the chain so far (samples), so a chain never outgrows `TURN_MAX_MS`.
 *  - PROVING: the words are final and wait for the phone's fresh nonce. They stay here until the proof succeeds (delivery takes
 *    over) so that a close, End or a failed proof still finds them: {@link take} is what keeps them, once.
 */
export class HeldWords {
  private held:
    | {
        text: string;
        turn: number;
        speechEndMs: number;
        heard: number;
        behindMs: number;
        short: boolean;
        began?: number;
      }
    | undefined;
  private proving: { text: string; turn: number; short?: boolean } | undefined;

  /** `vouched`: the open turn's stop word is vouched for by a speaker reading (see `holds`). */
  constructor(private readonly vouched: () => boolean = () => false) {}

  /** Whether unfinished words are waiting for the person to carry on. */
  get active(): boolean {
    return this.held !== undefined;
  }

  /** The held words with what came next, as one message (just `text` when nothing is held). */
  join(text: string): string {
    return this.held === undefined ? text : joinHeld(this.held.text, text);
  }

  /** Whether these words (the held ones joined with a new take of `heard` more samples) may be held further: room in the chain, and the person has not ended it. */
  room(words: string, heard: number, ending: { readonly muted: boolean; readonly capped: boolean }): boolean {
    const total = (this.held?.heard ?? 0) + heard;
    // A chain too long to be kept if the stream closed is sent instead of held further: it must never be only half-kept.
    if (utf8Bytes(words) > KEPT_WORDS_MAX_BYTES) return false;
    return !ending.muted && !ending.capped && total < TURN_MAX_SAMPLES;
  }

  /** Whether a too-short turn may wait too: room in the chain, and no unfinished sentence is waiting (those words were judged and accepted). */
  shortRoom(words: string, heard: number, ending: { readonly muted: boolean; readonly capped: boolean }): boolean {
    return (this.held === undefined || this.held.short) && this.room(words, heard, ending);
  }

  /** Whether these words are to be held again because they read as unfinished. A vouched stop word with fillers only ("Hold on.", "Stop, uh.") is a stop, never half a sentence: it acts at the turn's end. */
  holds(words: string, heard: number, ending: { readonly muted: boolean; readonly capped: boolean }): boolean {
    return this.room(words, heard, ending) && looksUnfinished(words) && !(this.vouched() && isStopWordOnly(words));
  }

  /** Whether the waiting words are a short turn the lock could not judge (never sent from the hold). */
  get short(): boolean {
    return this.held?.short === true;
  }

  /** `behindMs`: how far the phone's sound was behind the machine's clock when the words were held. `short`: held for the lock, not for the sentence. `began`: where THIS turn began (stream clock), kept so a stop held here is judged there when it goes, never at a later turn's onset. */
  hold(
    text: string,
    turn: number,
    speechEndMs: number,
    heard: number,
    behindMs: number,
    short = false,
    began?: number,
  ): void {
    const total = (this.held?.heard ?? 0) + heard;
    this.held = {
      text,
      turn,
      speechEndMs,
      heard: total,
      behindMs: Math.max(0, behindMs),
      short,
      ...(began === undefined ? {} : { began }),
    };
  }

  /**
   * Where the hold has got to: the phone's sound (`heardMs`), but never further behind the machine's clock (`nowMs`) than it was
   * when the words were held plus {@link HOLD_FALL_BEHIND_MS}, so sound that trickles in cannot hold the words longer than that.
   */
  clock(heardMs: number, nowMs: number): number {
    return this.held === undefined ? heardMs : Math.max(heardMs, nowMs - this.held.behindMs - HOLD_FALL_BEHIND_MS);
  }

  /** The waiting words, still held. */
  waiting():
    | { readonly text: string; readonly turn: number; readonly short: boolean; readonly began?: number }
    | undefined {
    return this.held;
  }

  /** The words go to the proof: they are no longer waiting for speech, but they are still not sent (see {@link take}). */
  prove(text: string, turn: number): void {
    this.held = undefined;
    this.proving = { text, turn };
  }

  /**
   * Words that are still being judged stand where the proof's do, the held ones they carry included, so a close meanwhile finds them all,
   * once. The answer puts back what was held before: call it when the judging is over and the stream still open. `short`: the lock never
   * judged them, so a close does not offer them for Send, as with a held one.
   */
  reserve(text: string, turn: number, short: boolean): () => void {
    const before = this.held;
    this.held = undefined;
    this.proving = { text, turn, short };
    return () => {
      this.proving = undefined;
      this.held = before;
    };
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
  take(): { readonly text: string; readonly turn: number; readonly short?: boolean } | undefined {
    const words = this.proving ?? this.held;
    this.held = undefined;
    this.proving = undefined;
    return words;
  }
}
