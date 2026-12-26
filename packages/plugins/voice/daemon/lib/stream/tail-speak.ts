import { splitVoice } from '@ferretry/plugin-conversation/contract';
import type { TailFeed } from '@ferretry/core-ferrets/contract';
import type { Clock, FerretId } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { ReplyOut } from './reply-out.ts';
import {
  type LineKind,
  type TailLooked,
  type TailReader,
  TICK_MS,
  createTailReader,
  staleProgress,
} from '../../../contract/index.ts';

/**
 * THE MACHINE SPEAKS THE FERRET'S LINES FROM ITS TAIL (V-3). One chat stream follows one ferret's Tail records from the END of
 * them (never a replay), gives each record to the shared reader (`contract/voice-reader.ts`: the rules the phone's fallback runs
 * too), and hands every line the reader says is new to the stream's reply voice. It is event driven: one `for await` over the
 * feed, started when the stream has claimed its ferret and aborted when the stream ends. Nothing here pages a feed or loops
 * without waiting for the next event. The cost of one record is the turn so far, not one line: the reader re-splits every
 * assistant row of the turn (at most 256 rows of 16 KiB each, see `contract/voice-reader.ts`), so the step is bounded but not tiny.
 *
 * ONLY THE NEWEST MESSAGE SPEAKS (owner 2026-12-24): the reader says `newer` (the first closed line of a newer message) or `newTurn`
 * (the person's own message), and the lines of the older ones this stream still holds are taken back before the new line is said. A
 * line whose first sound already went down cannot be recalled from the phone's player; only what is not sent yet is dropped.
 *
 * AT THE END OF A TURN only the closed `<voice>` lines not said live are read. A reply that used no tags is shown as text: reading
 * markdown aloud is the app's rule (`app/lib/voice-chat/speakable.ts`: code, tables and links described, one reading capped), and a
 * second copy of it here would sound different. It joins the daemon path with the move of that rule (V-3b).
 *
 * A tail rebuilt under the stream (`reset`) is re-anchored at the end with a fresh reader. A feed that fails ends the following
 * and says so in the log (a code, never words); what the machine did not say stays text for the device to read.
 */

/** What the following needs from the stream that owns it. */
export interface TailSpeakHost {
  readonly tail: TailFeed;
  readonly ferretId: string;
  readonly clock: Pick<Clock, 'after'>;
  readonly streamId: string;
  /** The stream's reply voice: lines go to it, and a line it has not begun to send can be taken back. */
  readonly out: Pick<ReplyOut, 'say' | 'dropLine' | 'hasStarted' | 'onCut'>;
  readonly log: { info(message: string, fields?: Record<string, string | number | boolean>): void };
}

interface Waiting {
  readonly readerId: string;
  readonly id: number;
  readonly kind: LineKind;
  progress: boolean;
}

/** The lines the machine may hold at once; the voice's own queue is no longer than this. */
const WAITING_MAX = 16;

/** Closed `<voice>` lines of a text: the grammar is Conversation's. `final`: the text is finished, so an unclosed block is the spoken answer. */
const closedLines = (text: string, final: boolean): readonly string[] =>
  splitVoice(text, { final }).flatMap(piece => (piece.kind === 'voice' && !piece.open ? [piece.text] : []));

/** A machine-voice chat stream speaks what its ferret's tail says (V-3): the stop of that following, or `undefined` when this stream follows none. */
export function followTail(
  parts: { readonly tail?: TailFeed | undefined } & Pick<TailSpeakHost, 'clock' | 'streamId' | 'log'>,
  start: { readonly reply?: string | undefined } | undefined,
  ferretId: string,
  out: TailSpeakHost['out'],
): (() => void) | undefined {
  if (parts.tail === undefined || start?.reply !== 'machine') return undefined;
  const { tail, clock, streamId, log } = parts;
  return startTailSpeak({ tail, ferretId, out, clock, streamId, log });
}

/** Starts following the ferret. Returns the stop: after it nothing more is said and the feed is let go. */
function startTailSpeak(host: TailSpeakHost): () => void {
  const abort = new AbortController();
  let waiting: Waiting[] = [];
  let following: TailReader | undefined;
  // The person cut the reply off: the rest of that turn is never said, whatever the ferret goes on to write.
  const stopCut = host.out.onCut(() => {
    waiting = [];
    following?.cut();
  });

  /** A newer line outdates the older ones known to be progress that nobody has begun to hear. */
  const prune = (): void => {
    waiting = waiting.filter(entry => !host.out.hasStarted(entry.id));
    // Lines that had begun to go down were filtered out above, so none of those left has started.
    const stale = new Set(staleProgress(waiting.map(({ kind, progress }) => ({ kind, progress, started: false }))));
    if (stale.size === 0) return;
    for (const entry of waiting) if (stale.has(waiting.indexOf(entry))) host.out.dropLine(entry.id);
    waiting = waiting.filter((_, index) => !stale.has(index));
  };

  const speak = (reader: TailReader, looked: TailLooked): void => {
    // ONLY THE NEWEST MESSAGE SPEAKS: the first closed line of a newer message, or the person's own new message, takes back every
    // line of the older ones that the machine still holds (a plain drop: the ferret is told nothing), before the new line is said.
    if (looked.newTurn === true || looked.newer === true) {
      // A line whose first sound already went down stays: it was heard, and the cut note reports what was heard.
      for (const entry of waiting) if (!host.out.hasStarted(entry.id)) host.out.dropLine(entry.id);
      waiting = [];
    }
    for (const line of looked.lines) {
      const id = host.out.say(line.text);
      if (id === undefined) continue;
      reader.accepted(line.id);
      waiting.push({ readerId: line.id, id, kind: line.kind, progress: false });
    }
    if (waiting.length > WAITING_MAX) waiting = waiting.slice(waiting.length - WAITING_MAX);
    const known = new Set(looked.progress);
    for (const entry of waiting) if (known.has(entry.readerId)) entry.progress = true;
    prune();
    if (looked.reading === undefined || looked.reading === '') return;
    // The end of the turn: the tagged lines nobody said live. An untagged reply has none, and stays text.
    for (const text of closedLines(looked.reading, true)) {
      const id = host.out.say(text);
      if (id !== undefined) waiting.push({ readerId: '', id, kind: 'line', progress: false });
    }
  };

  const follow = async (): Promise<void> => {
    for (;;) {
      const reader = createTailReader(closedLines);
      following = reader;
      waiting = [];
      let rebuilt = false;
      for await (const event of host.tail.subscribe(host.ferretId as FerretId, 'end', { signal: abort.signal })) {
        if (abort.signal.aborted) return;
        if (event.type === 'reset') {
          rebuilt = true;
          break;
        }
        speak(reader, reader.record(event.record));
      }
      if (abort.signal.aborted || !rebuilt) return;
      host.log.info('voice.stream.tail_reset', { stream: host.streamId });
      // The rebuilt tail is followed again from its end, after one tick so a feed that keeps resetting cannot spin.
      await new Promise<void>(resolve => host.clock.after(milliseconds(TICK_MS), resolve));
      if (abort.signal.aborted) return;
    }
  };

  void follow().catch((error: unknown) => {
    if (abort.signal.aborted) return;
    host.log.info('voice.stream.tail_lost', {
      stream: host.streamId,
      reason: error instanceof Error ? error.name : 'unknown',
    });
  });
  return () => {
    stopCut();
    abort.abort();
  };
}
