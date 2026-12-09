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
 * without waiting for the next event, so it costs the daemon's main thread one bounded step per record.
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
  readonly out: Pick<ReplyOut, 'say' | 'dropLine' | 'hasStarted'>;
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

/** Closed `<voice>` lines of a text: the grammar is Conversation's. */
const closedLines = (text: string): readonly string[] =>
  splitVoice(text).flatMap(piece => (piece.kind === 'voice' && !piece.open ? [piece.text] : []));

/** What a person would say aloud of a markdown reply: no code, no marks, no tags; one entry per paragraph. */
export function paragraphsToSpeak(markdown: string): readonly string[] {
  return markdown
    .replace(/```[\s\S]*?```/gu, ' ')
    .replace(/<\/?voice>/gu, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/`([^`]*)`/gu, '$1')
    .replace(/\n(?=[ \t]*(?:[-*+]|\d+[.)])[ \t])/gu, '\n\n')
    .replace(/^[ \t]*(?:#{1,6}|>|[-*+]|\d+[.)])[ \t]+/gmu, '')
    .replace(/(?<![\p{L}\p{N}])[*_]+|[*_]+(?![\p{L}\p{N}])/gu, '')
    .split(/\n[ \t]*\n/u)
    .map(paragraph => paragraph.replace(/\s+/gu, ' ').trim())
    .filter(paragraph => /[\p{L}\p{N}]/u.test(paragraph));
}

/** Starts following the ferret. Returns the stop: after it nothing more is said and the feed is let go. */
export function startTailSpeak(host: TailSpeakHost): () => void {
  const abort = new AbortController();
  let waiting: Waiting[] = [];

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
    // The end of the turn: the reply nobody said live (the whole of it when it used no tags, or the lines not said).
    const lines = closedLines(looked.reading);
    for (const text of lines.length > 0 ? lines : paragraphsToSpeak(looked.reading)) host.out.say(text);
  };

  const follow = async (): Promise<void> => {
    for (;;) {
      const reader = createTailReader(closedLines);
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
  return () => abort.abort();
}
