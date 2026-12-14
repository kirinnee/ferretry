import {
  ECHO_TAIL_MS,
  ECHO_WORDS_KEPT,
  isBackchannel,
  isEchoOf,
  isStopWordOnly,
  wordsOf,
} from '../../../contract/index.ts';

/**
 * WHAT THE MACHINE SAID A MOMENT AGO, for the echo check (voice echo fix). The phone's microphone can hear the reply and the
 * recognizer turns it into words; those words are the reply's own, not the person's. `Said` cannot answer that, because the
 * page's hush clears it about a second before a turn ends, so this keeps its own short memory that a cut does NOT clear.
 *
 * Words stay in memory only, like `Said`: never logged, never written.
 */
export class EchoMemory {
  /** The words of each piece of reply whose sound went down, with the stream-clock time that sound was projected to end. */
  private readonly pieces: { readonly words: readonly string[]; endMs: number }[] = [];
  private kept = 0;

  /** A piece of the reply went down as sound, projected to finish at `endMs`. */
  line(text: string, endMs: number): void {
    const words = wordsOf(text).slice(-ECHO_WORDS_KEPT);
    if (words.length === 0) return;
    this.pieces.push({ words, endMs });
    this.kept += words.length;
    while (this.kept > ECHO_WORDS_KEPT && this.pieces.length > 1) this.kept -= this.pieces.shift()?.words.length ?? 0;
  }

  /** More sound of the newest piece went down: it now runs to `endMs`. */
  extend(endMs: number): void {
    const newest = this.pieces.at(-1);
    if (newest !== undefined) newest.endMs = Math.max(newest.endMs, endMs);
  }

  /** The words whose sound ended no earlier than {@link ECHO_TAIL_MS} before `atMs`, oldest first, at most {@link ECHO_WORDS_KEPT}. */
  recent(atMs: number | undefined): readonly string[] {
    if (atMs === undefined) return [];
    const words = this.pieces.filter(piece => piece.endMs >= atMs - ECHO_TAIL_MS).flatMap(piece => piece.words);
    return words.length > ECHO_WORDS_KEPT ? words.slice(words.length - ECHO_WORDS_KEPT) : words;
  }
}

/** Why a turn said over the reply is not a message: the code its outcome carries, or `undefined` when it is sent. */
export type OverReplyDrop = 'backchannel' | 'stop_word' | 'echo';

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
  /** Counts only, never words: the log line `voice.stream.echo_dropped`. */
  readonly log: { info(message: string, fields?: Record<string, string | number | boolean>): void };
  readonly stream: string;
  readonly turn: number;
}

/**
 * Whether a finished chat turn said over the reply is the listener's noise (`Mm-hm`), the cut itself (a bare "Stop."), or the
 * reply's own words coming back. The first two are as before (only over the reply); an echo also counts in the tail just after.
 */
export function overReplyDrop(input: OverReplyInput): OverReplyDrop | undefined {
  if (!input.chat) return undefined;
  if (input.over && isBackchannel(input.text)) return 'backchannel';
  if (input.over && isStopWordOnly(input.text)) return 'stop_word';
  if ((input.over || input.near) && isEchoOf(input.text, input.recent)) {
    input.log.info('voice.stream.echo_dropped', {
      stream: input.stream,
      turn: input.turn,
      words: wordsOf(input.text).length,
    });
    return 'echo';
  }
  return undefined;
}
