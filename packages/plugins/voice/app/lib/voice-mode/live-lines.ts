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
 * ONE VOICE. A line is refused at the door (`say` is false) only when the machine's voice is ABSENT. While there is no stream (a
 * reopen after a lost link) the line waits, up to 32 lines (the oldest told `dropped` past it), and the panel hands it to the
 * next stream's lines (`takePending`, `adopt`); so does a line handed to a stream that went away before playing it (a retry that
 * never opened), and the line the ears were in goes on from the word after the last one heard, never from its start again. A line the machine refuses or fails to make, for any reason
 * (`queue_full`, `reply_voice_failed`, or its voice being gone), ends `failed`: it is owed, and the end-of-turn reading says it
 * once, in the session's one voice (the machine's unless that voice is gone; never the phone's for a refusal alone). Late sound never ends a line: after 1.5 s with
 * no sound `onWaiting` tells the panel it is catching up.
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
import type {
  HeardCut,
  LineWordsEvent,
  ReplyPlayer,
  SpeechLineEvent,
  VoiceStreamHandle,
} from '../stream/voice-stream.ts';
import { createLineTimings, type LineTimings } from './line-timings.ts';
import { CATCHING_UP_MS } from './machine-speaker.ts';

export interface LiveLine {
  /** The reader's identity of the line (its row and place in it): what `outdate` names. */
  readonly id: string;
  readonly text: string;
  readonly kind: LineKind;
}

/** The most lines kept while no stream is open; past it the oldest is told `dropped`. */
const PENDING_MAX = 32;

/** A line that was waiting for a stream, with whoever is to be told what became of it. */
export interface PendingLine {
  readonly line: LiveLine;
  readonly ended: (outcome: LineOutcome) => void;
}

/** What the voice-mode panel offers the page's reader of live lines. */
export interface LiveSink {
  /**
   * Speaks the line now (behind what is playing), or keeps it until the stream is back. `false`: the machine's voice is gone, and nothing was queued. `ended`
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
  /** Told `true` while any line handed to the stream has waited 1.5 s with no sound, and `false` once none does: the panel says it is catching up. */
  readonly onWaiting?: (waiting: boolean) => void;
  /** Runs `fn` once after `ms` unless the returned function is called first. A suite supplies its own clock. */
  readonly after?: (fn: () => void, ms: number) => () => void;
  /** Runs `tick` every `ms` until the returned function is called. A suite supplies its own clock. */
  readonly every?: (tick: () => void, ms: number) => () => void;
}

export interface LiveLines extends LiveSink {
  /** Feed every `onSpeech` event of the stream here. */
  onSpeech(event: SpeechLineEvent): void;
  /**
   * Feed the stream's `onHeardCut` event here: what was really heard when it ended. A line only handed to the player (still inside its
   * playback lead) goes back to wait for the next stream, a half-heard one goes on from the word after the last heard, a heard one is played.
   */
  onStreamCut(heard: HeardCut): void;
  /** Feed every `onLineWords` event of the stream here: the estimated word starts of the pieces of the lines being said. */
  onWords(words: LineWordsEvent): void;
  /**
   * The stream is going away: the lines none of which was heard (waiting for a stream, or handed to one that never played them) and
   * the rest of the line the ears were in are taken out (not told anything) to be adopted by the next stream's lines.
   */
  takePending(): readonly PendingLine[];
  /** The lines a stream before this one was still holding, said in order as if they had just arrived. */
  adopt(pending: readonly PendingLine[]): void;
  /**
   * The person stopped (barge-in, or speech won over the work): everything waiting and playing is dropped for good (told `dropped`,
   * never read again), and the machine is told it was the person, even when nothing was sounding.
   */
  hush(): void;
  /** The panel is going away: nothing is watched any more, and whatever was not played is told as such. */
  dispose(): void;
}

const DRAIN_CHECK_MS = 100;

interface Entry {
  readonly id: string;
  /** What is still to say: the whole line, or what was left of it when a stream ended before it was all heard. */
  text: string;
  /** The word timings of the pieces of this line, as their captions arrive. */
  timed: LineTimings;
  readonly kind: LineKind;
  readonly ended: (outcome: LineOutcome) => void;
  /** Known to be progress (the ferret went on working after it). */
  progress: boolean;
  /** A piece of it could not be made. */
  failed: boolean;
  /** Every piece has been handed to the player; it is PLAYED once the player has no sound left. */
  done: boolean;
  /** Handed to the stream; until then it waits for one to open and has no ids. */
  sent: boolean;
  /** The ids the stream gave the line (one unless it was cut to fit a frame); empty until it is sent. */
  ids: readonly number[];
  /** Where each stream piece starts in the whole line: a piece's word positions are its own, so the mark adds this. */
  starts: ReadonlyMap<number, number>;
  open: Set<number>;
  started: boolean;
  /** Stops the timer that says the line is catching up. */
  stopWait: (() => void) | null;
}

const setTimeoutClock = (fn: () => void, ms: number): (() => void) => {
  const timer = setTimeout(fn, ms);
  return () => clearTimeout(timer);
};

const setIntervalClock = (tick: () => void, ms: number): (() => void) => {
  const timer = setInterval(tick, ms);
  return () => clearInterval(timer);
};

export function createLiveLines(deps: LiveLinesDeps): LiveLines {
  const every = deps.every ?? setIntervalClock;
  const after = deps.after ?? setTimeoutClock;
  let entries: Entry[] = [];
  /** The lines that have waited past 1.5 s with no sound. */
  const catchingUp = new Set<Entry>();
  let stopWatch: (() => void) | null = null;
  let active = false;
  /** The line whose words are marked now, the last word told for it, and where that word ends in the whole line. */
  let marked: { readonly entry: Entry; readonly line: number; readonly word: number; readonly charEnd: number } | null =
    null;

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
    const charEnd = (entry.starts.get(at.id) ?? 0) + sounding.charEnd;
    marked = { entry, line: at.id, word: sounding.word, charEnd };
    deps.onMark?.({ text: entry.text, charEnd });
  };

  /** The line is no longer waiting for its first sound. */
  const unwait = (entry: Entry): void => {
    entry.stopWait?.();
    entry.stopWait = null;
    if (catchingUp.delete(entry) && catchingUp.size === 0) deps.onWaiting?.(false);
  };
  const waitFor = (entry: Entry): void => {
    entry.stopWait = after(() => {
      entry.stopWait = null;
      if (entry.started || !entries.includes(entry)) return;
      catchingUp.add(entry);
      if (catchingUp.size === 1) deps.onWaiting?.(true);
    }, CATCHING_UP_MS);
  };

  /** Hands a line to the stream. `false`: there is no stream, or the line has nothing to say. */
  const send = (entry: Entry): boolean => {
    const stream = deps.stream();
    if (stream === undefined) return false;
    const lines = stream.speak(entry.text);
    if (lines.length === 0) return false;
    const ids = lines.map(each => each.id);
    // The pieces are the line cut at spaces and joined by one space again: each starts after the pieces before it and their space.
    const starts = new Map<number, number>();
    let start = 0;
    for (const each of lines) {
      starts.set(each.id, start);
      start += each.text.length + 1;
    }
    entry.ids = ids;
    entry.starts = starts;
    entry.open = new Set(ids);
    entry.sent = true;
    waitFor(entry);
    return true;
  };
  const settle = (): void => {
    const now = entries.some(entry => entry.sent) || deps.player.remainingMs() > 0;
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
    for (const entry of finished) {
      unwait(entry);
      entry.ended('played');
    }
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
      unwait(entry);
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
    for (const entry of left) {
      unwait(entry);
      entry.ended(outcome);
    }
    if (active) {
      active = false;
      deps.onActive?.(false);
    }
  };

  /** Where in the line the ears had not yet been when a stream ended; `undefined` when all of it was heard. */
  const unheardFrom = (entry: Entry, heard: HeardCut): number | undefined => {
    for (const id of entry.ids) {
      if (id <= heard.through) continue;
      const start = entry.starts.get(id) ?? 0;
      if (heard.into?.id !== id || heard.into.samples <= 0) return start;
      const sounding = entry.timed.at(id, heard.into.samples);
      // Where the ears were in a piece is not known: a piece whose sound had begun counts as heard.
      if (sounding !== undefined) return start + sounding.charEnd;
    }
    return undefined;
  };

  return {
    say(line, ended) {
      // Gone is the voice being absent; no stream right now is a reopen, and the line waits for it.
      if (deps.replyState() === 'absent') return false;
      const entry: Entry = {
        id: line.id,
        text: line.text,
        timed: createLineTimings(),
        kind: line.kind,
        ended,
        progress: false,
        failed: false,
        done: false,
        sent: false,
        ids: [],
        starts: new Map(),
        open: new Set(),
        started: false,
        stopWait: null,
      };
      if (!send(entry) && deps.stream() !== undefined) return false;
      entries.push(entry);
      // Past the bound the oldest line still waiting for a stream is let go.
      const waiting = entries.filter(each => !each.sent);
      if (waiting.length > PENDING_MAX && waiting[0] !== undefined) {
        const oldest = waiting[0];
        entries = entries.filter(each => each !== oldest);
        oldest.ended('dropped');
      }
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
    takePending() {
      // The stream is going away and its sound with it: a line none of which was heard (waiting for a stream, or handed to one
      // that never played it) waits for the next stream whole, and the line the ears were in goes on from the word after the
      // last one heard (a line heard to its end, or one before it, is played). A line begun whose place is not known is left.
      const at = marked;
      const carried: PendingLine[] = [];
      const heard: Entry[] = [];
      const atIndex = at === null ? -1 : entries.indexOf(at.entry);
      entries.forEach((each, index) => {
        const line = { id: each.id, kind: each.kind };
        if (!each.started) carried.push({ line: { ...line, text: each.text }, ended: each.ended });
        else if (index < atIndex) heard.push(each);
        else if (index === atIndex && at !== null) {
          const rest = each.text.slice(at.charEnd).trim();
          if (rest === '') heard.push(each);
          else carried.push({ line: { ...line, text: rest }, ended: each.ended });
        }
      });
      const gone = new Set([...carried.map(each => each.line.id), ...heard.map(each => each.id)]);
      const leaving = entries.filter(each => gone.has(each.id));
      entries = entries.filter(each => !gone.has(each.id));
      unmark();
      for (const each of leaving) unwait(each);
      for (const each of heard) each.ended('played');
      return carried;
    },
    adopt(pending) {
      for (const each of pending) if (!this.say(each.line, each.ended)) each.ended('dropped');
    },
    onStreamCut(heard) {
      const played: Entry[] = [];
      for (const entry of entries) {
        if (!entry.started || entry.failed) continue;
        const from = unheardFrom(entry, heard);
        const rest = from === undefined ? '' : entry.text.slice(from).trim();
        unwait(entry);
        if (marked?.entry === entry) unmark();
        if (rest === '') {
          played.push(entry);
          continue;
        }
        // Its sound went with the stream: it waits for the next one, from where the ears were (`takePending` hands it over).
        entry.text = rest;
        entry.timed = createLineTimings();
        entry.ids = [];
        entry.starts = new Map();
        entry.open = new Set();
        entry.started = false;
        entry.sent = false;
        entry.done = false;
      }
      entries = entries.filter(each => !played.includes(each));
      for (const entry of played) entry.ended('played');
      settle();
    },
    onSpeech(event) {
      const entry = entries.find(each => each.ids.includes(event.id));
      if (entry === undefined) return;
      if (event.event === 'started') {
        entry.started = true;
        unwait(entry);
      } else {
        // A line the machine did not say is owed: the end-of-turn reading says it, in the session's voice (never silence).
        if (event.event === 'failed') entry.failed = true;
        entry.open.delete(event.id);
        if (entry.open.size === 0) {
          if (entry.failed) {
            entries = entries.filter(each => each !== entry);
            unwait(entry);
            if (marked?.entry === entry) unmark();
            entry.ended('failed');
          } else entry.done = true;
          flush();
          settle();
        }
      }
    },
    hush() {
      // The person stopped: the machine is told so even with nothing sounding (speech won over the ferret's work), because only a
      // stop the page made turns a bare "Stop." into the instruction to stop and wait (`daemon/lib/stream/deliver.ts`).
      deps.stream()?.interrupt();
      // A line already handed to the player (its entry is gone, its sound is not) is still the line in progress: it stops too.
      if (entries.length === 0 && !active && deps.player.remainingMs() <= 0) return;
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
