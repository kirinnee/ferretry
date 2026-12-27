import {
  ECHO_TAIL_MS,
  ECHO_WORDS_KEPT,
  echoWordsOf,
  FILLERS,
  isBackchannel,
  isEchoOf,
  isStopWordOnly,
  splitEcho,
  wordsOf,
} from '../../../contract/index.ts';

/** One piece of the reply whose sound went down: its words, which reply it belongs to, and when its sound began and ends. */
interface HeardPiece {
  readonly words: readonly string[];
  /** The same piece read for the log-only matcher ({@link echoWordsOf}): numbers as one value, names with their capital. */
  readonly read: readonly string[];
  /** Which reply: every hush starts a new one (`ReplyOut`'s hush count), so a replacement never inherits the old words. */
  readonly reply: number;
  /** When its first sound plays (stream clock, ms): sound goes down up to two seconds before that. */
  readonly startMs: number;
  /** When its sound is projected to end (stream clock, ms). */
  endMs: number;
}

/**
 * WHAT THE MACHINE SAID A MOMENT AGO, for the echo check (voice echo fix). The phone's microphone can hear the reply and the
 * recognizer turns it into words; those words are the reply's own, not the person's. `Said` cannot answer that, because the
 * page's hush clears it about a second before a turn ends, so this keeps its own short memory that a cut does NOT clear.
 *
 * The memory is PER REPLY (review 3378, 3): a turn is compared with the reply that was playing when its speech began, so the
 * cut reply's words still count for the turn that was in flight when it was cut (and in its tail), but never once a
 * replacement has started.
 *
 * Words stay in memory only, like `Said`: never logged, never written.
 */
export class EchoMemory {
  private pieces: HeardPiece[] = [];
  private kept = 0;

  constructor(private readonly nowMs: () => number) {}

  /** A piece of reply `reply` went down as sound that plays from `startMs` to `endMs`. */
  line(text: string, reply: number, startMs: number, endMs: number): void {
    const words = wordsOf(text).slice(-ECHO_WORDS_KEPT);
    if (words.length === 0) return;
    this.pieces.push({ words, read: echoWordsOf(text).slice(-ECHO_WORDS_KEPT), reply, startMs, endMs });
    this.kept += words.length;
    while (this.kept > ECHO_WORDS_KEPT && this.pieces.length > 1) this.kept -= this.pieces.shift()?.words.length ?? 0;
  }

  /** More sound of the newest piece went down: it now runs to `endMs`. */
  extend(endMs: number): void {
    const newest = this.pieces.at(-1);
    if (newest !== undefined) newest.endMs = Math.max(newest.endMs, endMs);
  }

  /** The person stopped the reply at `atMs`: what would have played after it was never heard. */
  cut(atMs: number): void {
    this.pieces = this.pieces.filter(piece => piece.startMs < atMs);
    for (const piece of this.pieces) piece.endMs = Math.min(piece.endMs, atMs);
    this.kept = this.pieces.reduce((sum, piece) => sum + piece.words.length, 0);
  }

  /**
   * The words of the reply that was playing at `atMs` (the newest whose sound had begun by then) whose sound ended no earlier
   * than {@link ECHO_TAIL_MS} before it, oldest first, at most {@link ECHO_WORDS_KEPT}. Never one that has not played yet.
   */
  recent(atMs: number | undefined): readonly string[] {
    return this.window(atMs, piece => piece.words);
  }

  /** {@link recent}, read for the log-only matcher. */
  recentRead(atMs: number | undefined): readonly string[] {
    return this.window(atMs, piece => piece.read);
  }

  private window(atMs: number | undefined, pick: (piece: HeardPiece) => readonly string[]): readonly string[] {
    if (atMs === undefined) return [];
    const reply = this.pieces.findLast(piece => piece.startMs <= atMs)?.reply;
    if (reply === undefined) return [];
    const now = this.nowMs();
    const words = this.pieces
      .filter(piece => piece.reply === reply && piece.startMs <= now && piece.endMs >= atMs - ECHO_TAIL_MS)
      .flatMap(pick);
    return words.length > ECHO_WORDS_KEPT ? words.slice(words.length - ECHO_WORDS_KEPT) : words;
  }
}

/** Why a turn said over the reply is not a message: the code its outcome carries, or `undefined` when it is sent. */
export type OverReplyDrop = 'backchannel' | 'stop_word' | 'echo' | 'fragment';

export interface OverReplyInput {
  readonly text: string;
  /** Only a chat turn is dropped; a dictation or a test keeps every word. */
  readonly chat: boolean;
  /** The turn began while the reply was certainly heard. */
  readonly over: boolean;
  /** It began within the echo tail after a run of reply sound, or inside one. */
  readonly near: boolean;
  /** The reply words recently heard ({@link EchoMemory.recent}). */
  readonly recent: readonly string[];
  /** The same words read for the log-only matcher ({@link EchoMemory.recentRead}). */
  readonly recentRead: readonly string[];
  /** Counts only, never words: the log line `voice.stream.echo_dropped`. */
  readonly log: { info(message: string, fields?: Record<string, string | number | boolean>): void };
  /** Numbers the echo drop's log line also carries (how long after the reply, what the lock heard). */
  readonly detail?: Readonly<Record<string, string | number | boolean>>;
  readonly stream: string;
  readonly turn: number;
}

/**
 * One-letter words of the languages the pinned recogniser (Parakeet TDT 0.6B v3: bg cs da de el en es et fi fr hr hu it lt lv mt
 * nl pl pt ro ru sk sl sv uk) can write: English a/i/o, Russian я/и/а/в/к/о/с/у, Ukrainian і/в/з/й, Polish/Czech/Slovak/Slovene/Croatian
 * i/a/o/u/w/z/v/k, Spanish/Portuguese/Italian/French a/e/o/y/u/à/é/è/ò, Swedish/Danish å, Dutch u, Bulgarian ъ. The Latin "s" is left out on purpose: a
 * lone "S." is the misheard "Stop." this rule exists for. A lone one of the rest is a real answer ("Я.", "A."), so it is never a fragment.
 */
const ONE_LETTER_WORDS: ReadonlySet<string> = new Set([...'aeiouyvwzk', ...'яиавкосуійъ', ...'àéèòå']);

/**
 * True when the words are only one-letter pieces that are not words (`S.`, `T.`, `s s`): a misheard "Stop." is not a message. A digit
 * is kept (a lone "5" is an answer), a word of two letters or more (`No.`, `Ok.`) is real, and so is a one-letter word of a language
 * the recogniser supports ({@link ONE_LETTER_WORDS}).
 */
export function isFragment(text: string): boolean {
  const words = wordsOf(text);
  return words.length > 0 && words.every(word => /^\p{L}$/u.test(word) && !ONE_LETTER_WORDS.has(word.toLowerCase()));
}

/**
 * True when the WHOLE utterance is "stop it" (hesitations aside: `Stop it.`, `Stop it, er.`). Not part of `isStopWordOnly`, which about
 * eighteen places read, also in silence, where "Stop it." may be meant for the work: it is the cut only over a playing reply. A longer
 * one ("stop it from printing", "please stop it") is an instruction and is sent.
 */
export function isStopItOnly(text: string): boolean {
  const words = wordsOf(text).filter(word => !FILLERS.has(word));
  return words.length === 2 && words[0] === 'stop' && words[1] === 'it';
}

/**
 * Whether a finished chat turn said over the reply is the listener's noise (`Mm-hm`), the cut itself (a bare "Stop."), a lone
 * non-word letter (`S.`, said while the reply plays, `fragment`), or the reply's own words coming back. The first two are as before (only over the reply); an echo also counts in the tail just after.
 * The exact-word check (`isEchoOf`) decides. The newer matcher (`splitEcho`) only COUNTS, in `voice.stream.echo_checked`: what it
 * would have said and how many words it would have dropped; it never changes what is sent.
 */
export function overReplyDrop(input: OverReplyInput): OverReplyDrop | undefined {
  if (!input.chat) return undefined;
  if (input.over && isBackchannel(input.text)) return 'backchannel';
  if (input.over && (isStopWordOnly(input.text) || isStopItOnly(input.text))) return 'stop_word';
  if (input.over && isFragment(input.text)) {
    input.log.info('voice.stream.fragment_dropped', { stream: input.stream, turn: input.turn });
    return 'fragment';
  }
  if (input.over || input.near) checkOnly(input);
  if ((input.over || input.near) && isEchoOf(input.text, input.recent)) {
    input.log.info('voice.stream.echo_dropped', {
      stream: input.stream,
      turn: input.turn,
      words: wordsOf(input.text).length,
      over: input.over,
      near: input.near,
      ...input.detail,
    });
    return 'echo';
  }
  return undefined;
}

/** Runs the log-only matcher on a final transcript over the reply: counts and the verdict, never a word. */
function checkOnly(input: OverReplyInput): void {
  const split = splitEcho(input.text, input.recentRead);
  const words = wordsOf(input.text).length;
  const kept = wordsOf(split.kept).length;
  input.log.info('voice.stream.echo_checked', {
    stream: input.stream,
    turn: input.turn,
    verdict: split.verdict,
    words,
    kept,
    wouldDrop: words - kept,
    acted: false,
  });
}
