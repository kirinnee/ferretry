import {
  ECHO_TAIL_MS,
  ECHO_WORDS_KEPT,
  echoWordsOf,
  isBackchannel,
  isStopWordOnly,
  splitEcho,
  wordsOf,
} from '../../../contract/index.ts';

/** One piece of the reply whose sound went down: its words, which reply it belongs to, and when its sound began and ends. */
interface HeardPiece {
  readonly words: readonly string[];
  /** Which reply: every hush starts a new one (`ReplyOut`'s hush count), so a replacement never inherits the old words. */
  readonly reply: number;
  /** When its first sound went down (stream clock, ms). */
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
  private readonly pieces: HeardPiece[] = [];
  private kept = 0;

  /** A piece of reply `reply` went down as sound at `startMs`, projected to finish at `endMs`. */
  line(text: string, reply: number, startMs: number, endMs: number): void {
    // Each piece read on its own: a number never runs on across two pieces, and its names keep their capitals.
    const words = echoWordsOf(text).slice(-ECHO_WORDS_KEPT);
    if (words.length === 0) return;
    this.pieces.push({ words, reply, startMs, endMs });
    this.kept += words.length;
    while (this.kept > ECHO_WORDS_KEPT && this.pieces.length > 1) this.kept -= this.pieces.shift()?.words.length ?? 0;
  }

  /** More sound of the newest piece went down: it now runs to `endMs`. */
  extend(endMs: number): void {
    const newest = this.pieces.at(-1);
    if (newest !== undefined) newest.endMs = Math.max(newest.endMs, endMs);
  }

  /**
   * The words of the reply that was playing at `atMs` (the newest whose sound had begun by then) whose sound ended no earlier
   * than {@link ECHO_TAIL_MS} before it, oldest first, at most {@link ECHO_WORDS_KEPT}.
   */
  recent(atMs: number | undefined): readonly string[] {
    if (atMs === undefined) return [];
    const reply = this.pieces.findLast(piece => piece.startMs <= atMs)?.reply;
    if (reply === undefined) return [];
    const words = this.pieces
      .filter(piece => piece.reply === reply && piece.endMs >= atMs - ECHO_TAIL_MS)
      .flatMap(piece => piece.words);
    return words.length > ECHO_WORDS_KEPT ? words.slice(words.length - ECHO_WORDS_KEPT) : words;
  }
}

/** Why a turn said over the reply is not a message: the code its outcome carries, or `undefined` when it is sent. */
type OverReplyDrop = 'backchannel' | 'stop_word' | 'echo';

/** What becomes of a turn said over the reply: it is dropped (with why), or what is left of it after the reply's own words go is sent. */
export type OverReply =
  | { readonly drop: OverReplyDrop; readonly send?: undefined }
  | { readonly send: string; readonly drop?: undefined };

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
  /** Counts only, never words: the log line `voice.stream.echo_checked`. */
  readonly log: { info(message: string, fields?: Record<string, string | number | boolean>): void };
  readonly stream: string;
  readonly turn: number;
  /** Whether an echo verdict decides anything ({@link ECHO_TEXT_ACTS}); off, it is only counted in the log. */
  readonly acts: boolean;
}

/**
 * Whether a finished chat turn said over the reply is the listener's noise (`Mm-hm`), the cut itself (a bare "Stop."), or the
 * reply's own words coming back. The first two are as before (only over the reply); an echo also counts in the tail just after.
 * The echo check is LOG-ONLY unless `acts`: it counts what it would have dropped and the turn is sent whole. On, a turn that is
 * the reply's words AND the person's ("mixed") sends the person's words alone. `undefined`: send the turn as heard.
 */
export function overReplyDrop(input: OverReplyInput): OverReply | undefined {
  if (!input.chat) return undefined;
  if (input.over && isBackchannel(input.text)) return { drop: 'backchannel' };
  if (input.over && isStopWordOnly(input.text)) return { drop: 'stop_word' };
  if (!input.over && !input.near) return undefined;
  const split = splitEcho(input.text, input.recent);
  const words = wordsOf(input.text).length;
  const kept = wordsOf(split.kept).length;
  input.log.info('voice.stream.echo_checked', {
    stream: input.stream,
    turn: input.turn,
    verdict: split.verdict,
    words,
    kept,
    wouldDrop: words - kept,
    acted: input.acts,
  });
  if (!input.acts || split.verdict === 'person') return undefined;
  if (split.verdict === 'echo') return { drop: 'echo' };
  // What is left over the reply is a bare "Stop.": it is the cut itself, as when it is said alone.
  if (input.over && isStopWordOnly(split.kept)) return { drop: 'stop_word' };
  return { send: split.kept };
}
