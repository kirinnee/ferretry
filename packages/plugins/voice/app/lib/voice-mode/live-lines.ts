/**
 * SPEAKING WHILE THE FERRET WORKS (voice mode V4). A `<voice>` line that is finished mid-turn is handed to the machine's
 * reply voice at once: it plays behind the piece that is playing now and never waits for the turn to end. This is the
 * second channel of the machine's voice; the first (`machine-speaker.ts`) reads a whole finished reply as one reading.
 *
 * THE QUEUE POLICY. Progress lines can arrive faster than they are spoken. A line is dropped only when it is KNOWN to be
 * progress (the reader of the rows says so: the ferret went on to use a tool after it, so it was not the end of the turn),
 * nothing of it has been heard, and a NEWER line is waiting behind it: the person would hear stale news after newer news.
 * When unsure, a line is kept. Three things are never dropped:
 *
 *   - the FIRST line of a turn (the answer that says the ferret heard you),
 *   - any line nobody has said is progress (the result, and the parts of it, are never told apart from it by arrival), and
 *   - a line whose first sound has already played (it is being said; a drop would cut it off mid-word).
 *
 * The newest line is never dropped, so the last thing said is always the latest thing known.
 *
 * WHEN: a line is taken back the moment a NEWER line ARRIVES (`say`), as well as when the reader later says a waiting line is
 * progress (`outdate`): waiting for the next tool call would let stale news play first. The tab going to the background stops
 * whatever is waiting or playing with the same plain hush a reading gets (`quiet`): no cut, no heard-note, nothing read again.
 *
 * A LINE IS KNOWN BY ITS ID, never by its words: the same sentence can be progress in one place and the result in another, and
 * only the line the reader named is outdated.
 *
 * WHAT BECAME OF EACH LINE is told to whoever handed it over (`ended`): `played` (every piece finished playing), `dropped`
 * (outdated on purpose: it is never read again), `hushed` (the tab went to the background: the line counts as said, heard or not,
 * and is never read again), `failed` (a piece could not be made: the end-of-turn reading says it, and one
 * already waiting to decide is told at once) or `unplayed` (the person talked over it, or the panel went away: the end-of-turn
 * reading says it, but nothing starts one that was already decided). A line the voice refuses at the door (`say` is false) was never queued.
 *
 * Nothing here keeps or logs the words beyond the line waiting: a waiting line is held as its words (to name it when the
 * reader says it is progress), its id, the ids the stream gave it and a kind.
 */
import { staleProgress, type LineKind, type LineOutcome, type ReplyState } from '../../../contract/index.ts';
import type { LineWordsEvent, ReplyPlayer, SpeechLineEvent, VoiceStreamHandle } from '../stream/voice-stream.ts';
import { createLineTimings, type LineTimings } from './line-timings.ts';

export interface LiveLine {
  /** The reader's identity of the line (its row and place in it): what `outdate` names. */
  readonly id: string;
  readonly text: string;
  readonly kind: LineKind;
}

/** What the voice-mode panel offers the page's reader of live lines. */
export interface LiveSink {
  /**
   * Speaks the line now (behind what is playing). `false`: the machine's voice cannot take it, and nothing was queued. `ended`
   * is told what became of the line, once, when it is settled.
   */
  say(line: LiveLine, ended: (outcome: LineOutcome) => void): boolean;
  /** These lines (by id) are known to be progress: any of them still waiting behind a newer line is dropped. */
  outdate(ids: readonly string[]): void;
  /**
   * The tab went to the background: whatever is waiting, playing or still draining stops the way a reading does: a plain hush (no
   * cut: the person's ears were not where they stopped it, so the ferret is told nothing). Each line waiting or playing is told
   * `hushed` (said, heard or not: never read again). Does nothing when no line is waiting and no sound is left.
   */
  quiet(): void;
}

export interface LiveLinesDeps {
  /** The open stream, once there is one. */
  readonly stream: () => Pick<VoiceStreamHandle, 'speak' | 'drop' | 'interrupt' | 'hush'> | undefined;
  /** Where the machine's reply voice is; `undefined` before the stream said. */
  readonly replyState: () => ReplyState | undefined;
  readonly player: Pick<ReplyPlayer, 'remainingMs'> & Partial<Pick<ReplyPlayer, 'position'>>;
  /**
   * Told how far the voice is in the line being said (its own text and the end of the word sounding), and `null` once no line is
   * marked: what draws the words said on the page (`reading-mark.ts`). Only a line the machine gave word timings for is marked.
   */
  readonly onMark?: (mark: { readonly text: string; readonly charEnd: number } | null) => void;
  /** Told when the machine's voice starts and stops being heard for live lines. */
  readonly onActive?: (active: boolean) => void;
  /** Runs `tick` every `ms` until the returned function is called. A suite supplies its own clock. */
  readonly every?: (tick: () => void, ms: number) => () => void;
}

export interface LiveLines extends LiveSink {
  /** Feed every `onSpeech` event of the stream here. */
  onSpeech(event: SpeechLineEvent): void;
  /** Feed every `onLineWords` event of the stream here: the estimated word starts of the pieces of the lines being said. */
  onWords(words: LineWordsEvent): void;
  /** The person talked over it (barge-in): everything waiting and playing is dropped for good (told `dropped`, never read again). */
  hush(): void;
  /** The panel is going away: nothing is watched any more, and whatever was not played is told as such. */
  dispose(): void;
}

const DRAIN_CHECK_MS = 100;

interface Entry {
  readonly id: string;
  readonly text: string;
  /** The word timings of the pieces of this line, as their captions arrive. */
  readonly timed: LineTimings;
  readonly kind: LineKind;
  readonly ended: (outcome: LineOutcome) => void;
  /** Known to be progress (the ferret went on working after it). */
  progress: boolean;
  /** A piece of it could not be made. */
  failed: boolean;
  /** Every piece has been handed to the player; it is PLAYED once the player has no sound left. */
  done: boolean;
  /** The ids the stream gave the line (one unless it was cut to fit a frame). */
  readonly ids: readonly number[];
  /** Where each stream piece starts in the whole line: a piece's word positions are its own, so the mark adds this. */
  readonly starts: ReadonlyMap<number, number>;
  readonly open: Set<number>;
  started: boolean;
}

const setIntervalClock = (tick: () => void, ms: number): (() => void) => {
  const timer = setInterval(tick, ms);
  return () => clearInterval(timer);
};

export function createLiveLines(deps: LiveLinesDeps): LiveLines {
  const every = deps.every ?? setIntervalClock;
  let entries: Entry[] = [];
  let stopWatch: (() => void) | null = null;
  let active = false;
  /** The line whose words are marked now, and the last word told for it. */
  let marked: { readonly entry: Entry; readonly line: number; word: number } | null = null;

  /** Nothing is marked any more: the page is told once. */
  const unmark = (): void => {
    if (marked === null) return;
    marked = null;
    deps.onMark?.(null);
  };
  /** The word sounding now, told when it changes. */
  const mark = (): void => {
    const at = deps.onMark === undefined ? undefined : deps.player.position?.();
    const entry = at === undefined ? undefined : entries.find(each => each.ids.includes(at.id));
    const sounding = at === undefined || entry === undefined ? undefined : entry.timed.at(at.id, at.samples);
    if (at === undefined || entry === undefined || sounding === undefined) return;
    if (marked !== null && marked.entry === entry && marked.line === at.id && marked.word === sounding.word) return;
    marked = { entry, line: at.id, word: sounding.word };
    deps.onMark?.({ text: entry.text, charEnd: (entry.starts.get(at.id) ?? 0) + sounding.charEnd });
  };

  const settle = (): void => {
    const now = entries.length > 0 || deps.player.remainingMs() > 0;
    if (now === active) return;
    active = now;
    deps.onActive?.(now);
  };
  /** A line is played when every piece has been handed over AND the player has finished with what it was given. */
  const flush = (): void => {
    if (deps.player.remainingMs() > 0) return;
    const finished = entries.filter(entry => entry.done);
    if (finished.length === 0) return;
    entries = entries.filter(entry => !entry.done);
    if (marked !== null && finished.includes(marked.entry)) unmark();
    for (const entry of finished) entry.ended('played');
  };
  const watch = (): void => {
    if (stopWatch !== null) return;
    stopWatch = every(() => {
      mark();
      flush();
      settle();
      if (!active) {
        stopWatch?.();
        stopWatch = null;
      }
    }, DRAIN_CHECK_MS);
  };

  /** The lines the newest one outdates are taken back from the machine and told as dropped. */
  const prune = (): void => {
    const stale = new Set(staleProgress(entries));
    if (stale.size === 0) return;
    const stream = deps.stream();
    const gone = entries.filter((_, index) => stale.has(index));
    entries = entries.filter((_, index) => !stale.has(index));
    if (marked !== null && gone.includes(marked.entry)) unmark();
    for (const entry of gone) {
      stream?.drop(entry.ids);
      entry.ended('dropped');
    }
  };
  /** Everything waiting or playing is over without having been played (or dropped on purpose). */
  const abandon = (outcome: 'unplayed' | 'hushed' | 'dropped' = 'unplayed'): void => {
    const left = entries;
    entries = [];
    stopWatch?.();
    stopWatch = null;
    unmark();
    for (const entry of left) entry.ended(outcome);
    if (active) {
      active = false;
      deps.onActive?.(false);
    }
  };

  return {
    say(line, ended) {
      const stream = deps.stream();
      if (stream === undefined || deps.replyState() === 'absent') return false;
      const lines = stream.speak(line.text);
      if (lines.length === 0) return false;
      const ids = lines.map(each => each.id);
      // The pieces are the line cut at spaces and joined by one space again: each starts after the pieces before it and their space.
      const starts = new Map<number, number>();
      let start = 0;
      for (const each of lines) {
        starts.set(each.id, start);
        start += each.text.length + 1;
      }
      entries.push({
        id: line.id,
        text: line.text,
        timed: createLineTimings(),
        kind: line.kind,
        ended,
        progress: false,
        failed: false,
        done: false,
        ids,
        starts,
        open: new Set(ids),
        started: false,
      });
      // A newer line is in: older lines that were already known to be progress are stale NOW, not at the next tool call.
      prune();
      settle();
      watch();
      return true;
    },
    outdate(ids) {
      const known = new Set(ids);
      for (const entry of entries) if (known.has(entry.id)) entry.progress = true;
      // The newer line is in; the older ones that only said "still working" are now stale.
      prune();
    },
    onWords(words) {
      entries.find(each => each.ids.includes(words.id))?.timed.add(words);
    },
    onSpeech(event) {
      const entry = entries.find(each => each.ids.includes(event.id));
      if (entry === undefined) return;
      if (event.event === 'started') entry.started = true;
      else {
        if (event.event === 'failed') entry.failed = true;
        entry.open.delete(event.id);
        if (entry.open.size === 0) {
          if (entry.failed) {
            entries = entries.filter(each => each !== entry);
            if (marked?.entry === entry) unmark();
            entry.ended('failed');
          } else entry.done = true;
          flush();
          settle();
        }
      }
    },
    hush() {
      // A line already handed to the player (its entry is gone, its sound is not) is still the line in progress: it stops too.
      if (entries.length === 0 && !active && deps.player.remainingMs() <= 0) return;
      deps.stream()?.interrupt();
      abandon('dropped');
    },
    quiet() {
      // Nothing waits and no sound is draining (a later piece may have failed after earlier sound was handed over: the queue is
      // empty and the sound is not): nothing to stop. The stream view is shared, so a reading hushed beside us is hushed once.
      if (entries.length === 0 && deps.player.remainingMs() <= 0) return;
      deps.stream()?.hush();
      abandon('hushed');
    },
    dispose: () => abandon(),
  };
}
