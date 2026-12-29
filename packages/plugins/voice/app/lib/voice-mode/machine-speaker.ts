/**
 * THE MACHINE'S REPLY VOICE AS A SPEAKER. A `SpeakerPort` over the voice stream: the reading controller hands it the
 * captions of a reply (the `<voice>` lines), each is sent to the machine to be spoken in Kokoro, and the sound comes back
 * down the same stream into the player. Voice mode attaches ONE of it to the page's read-aloud controller for the whole
 * session (every stream the session opens), so Auto-read, the chip and "stop" all work on it as they do on the device's own voice.
 *
 * ONE VOICE. Late sound never switches voice: a reading whose first sound is slow (it waits behind speech already queued, at the
 * downlink's 1x pace) just waits, and `onWaiting` tells the panel to say it is catching up. The device's own voice reads a reading
 * only when the machine's voice is GONE.
 *
 * A READING IS NEVER LOST TO A BUSY OR RECONNECTING STREAM. Its captions are handed to the machine a few at a time
 * (`READING_WINDOW` lines not yet made), the rest wait here and go as lines are made, so a long reading never fills the machine's
 * queue by itself. A line the machine refuses because its queue is full (live lines filled it) goes back to wait here with every
 * later line of the reading, and is offered again a second later, in order, on the same voice. While there is no stream (a
 * reconnect, or a retry that never opened) the reading waits here, and when the session's next stream is there, whatever of it was
 * not heard is handed to that one: a line the ears were in the middle of goes on from the word after the last one heard, never
 * from its start again.
 *
 * WHAT IT TELLS THE CONTROLLER
 *
 *   - `unavailable` BEFORE any sound was heard, only when the machine's voice is gone (no reply voice, or a line failed with
 *     `reply_voice_absent` / `reply_voice_slow`) AND the call decided for the phone's voice (`deviceMayRead`): the controller then reads
 *     the same words in the device's own voice. In a call that kept the machine's voice (one voice, always) it is `failed` instead: the
 *     words stay in the chat, nothing is spoken, and the next reading tries the machine's voice again.
 *   - `failed` when the voice goes after sound was heard, or when every line was refused for another reason (`reply_voice_failed`)
 *     and nothing was heard: never read again by another voice. One line failing that way is only skipped; the rest still play.
 *   - `segment` when a caption begins to be HEARD (its sound arrives up to two seconds before that), `end` once all of it has arrived AND been played, `stopped` after
 *     `stop()` (the person's own "stop", or barge-in).
 *
 * A NEW READING QUEUES BEHIND THE ONE BEING SAID (owner call 2026-12-20: "even if it sends a voice block back, it doesn't speak it").
 * Every agent voice block is spoken, in order, once: a reading that arrives while another is still being said waits here, whole,
 * and begins when the one before it is over, so a new block never hushes the unspoken lines of the one before it. Only a stop
 * ends them: `stop()` silences the player, tells the machine to drop what it has not yet spoken, and empties the queue as well.
 * When it is the PERSON who stopped (the reason says so), it also tells where their ears were, so the ferret can be told what was
 * heard; any other stop (the tab going to the background) is a plain hush. Nothing here keeps the words beyond the readings.
 */
import type { ReplyState } from '../../../contract/index.ts';
import type { SpeakerEvent, SpeakerPort, SpeakRequest, SpokenWord } from '../voice-chat/ports.ts';
import type {
  HeardCut,
  LineWordsEvent,
  ReplyPlayer,
  SpeechLineEvent,
  VoiceStreamHandle,
} from '../stream/voice-stream.ts';
import { createLineTimings, type LineTimings } from './line-timings.ts';

type StreamView = Pick<VoiceStreamHandle, 'speak' | 'hush' | 'interrupt' | 'drop'>;

export interface MachineSpeakerDeps {
  /** The open stream, once there is one. A new value is a new stream (the session reopened it). */
  readonly stream: () => StreamView | undefined;
  /** Where the machine's reply voice is; `undefined` before the stream said. */
  readonly replyState: () => ReplyState | undefined;
  /** `position` is what tells which word is sounding; without it no word is ever named. */
  readonly player: Pick<ReplyPlayer, 'remainingMs'> & Partial<Pick<ReplyPlayer, 'position'>>;
  /** Told when the machine's voice starts and stops being the one reading, so the panel knows whose sound is on. */
  readonly onActive?: (active: boolean) => void;
  /** Runs `tick` every `ms` until the returned function is called. A suite supplies its own clock. */
  readonly every?: (tick: () => void, ms: number) => () => void;
  /** Told `true` when a reading has waited 1.5 s with no sound, and `false` once its first sound, its end or its stop comes: the panel says it is catching up. */
  readonly onWaiting?: (waiting: boolean) => void;
  /** Runs `fn` once after `ms` unless the returned function is called first. A suite supplies its own clock. */
  readonly after?: (fn: () => void, ms: number) => () => void;
  /**
   * Whether a reading the machine's voice cannot make (its voice is gone) may be handed to another voice (`unavailable`: the
   * controller then reads it in the phone's own voice). Absent: yes. Voice mode says no unless the call chose the phone's voice: a
   * broken machine voice ends the reading `failed`, speaks nothing, and the next message tries it again.
   */
  readonly deviceMayRead?: () => boolean;
}

/** The word the person's ears are on, in a line the machine is speaking. */
interface HeardWord {
  /** The caption (the `segments` entry of the request) the line belongs to. */
  readonly caption: number;
  /** The stream's id for the line. */
  readonly line: number;
  /** Which word of the line is sounding (0 before the first word starts; the last word once the line is over). */
  readonly word: number;
  /** Where that word ends in the line's SPOKEN text (numbers are written out there, so it can differ from the caption's own text). */
  readonly charEnd: number;
}

export interface MachineSpeaker extends SpeakerPort {
  /** Feed every `onSpeech` event of the stream here. */
  onSpeech(event: SpeechLineEvent): void;
  /** Feed the stream's `onHeardCut` event here: what was really heard when it ended, so a line that had only been handed to the player is read again. */
  onStreamCut(heard: HeardCut): void;
  /** Feed every `onLineWords` event of the stream here: the estimated word starts of the pieces of the lines being read. */
  onWords(words: LineWordsEvent): void;
  /** The word sounding now, or `undefined` when the machine is not reading, the sound's place is not known, or its line has no word timings. */
  heardWord(): HeardWord | undefined;
}

/**
 * How long a reading waits for its first sound before the panel says it is catching up. Measured: the first sound comes 0.4 to
 * 0.6 s after a line is sent when nothing is queued ahead of it; behind long speech it waits as long as that speech plays.
 */
export const CATCHING_UP_MS = 1_500;

/**
 * The most lines of ONE reading the machine holds at a time (handed over, not yet made). The machine's queue holds 64
 * (`SPEAK_QUEUE_MAX`); a reading takes at most a quarter of it, so live lines always find room beside it.
 */
export const READING_WINDOW = 16;

/** The machine's voice does not fit in its memory now. */
export const REPLY_NO_ROOM = 'reply_voice_no_room';

/** A line the machine said it cannot make at all (its voice is gone), as opposed to one it refused or failed to make. */
export const isVoiceGone = (code: string | undefined): boolean =>
  code === 'reply_voice_absent' ||
  code === 'reply_voice_slow' ||
  code === 'reply_voice_too_slow' ||
  code === REPLY_NO_ROOM;

/** The machine refused a line because too many were waiting: it is offered again, never skipped. */
const QUEUE_FULL = 'queue_full';

/** How often the reading is looked after: the word sounding, the next lines to hand over, and whether it has been heard to its end. */
const TICK_MS = 100;

/** After a full queue, how many ticks pass before the refused line is offered again (one second). */
const REQUEUE_TICKS = 10;

/** Words of a caption still to hand to the machine: the caption, where they start in it, and the words. */
interface Piece {
  readonly caption: number;
  readonly start: number;
  readonly text: string;
}

/** A line handed to the current stream. */
interface Line extends Piece {
  /** All its sound has arrived. */
  finished: boolean;
}

interface Reading {
  /** Who is told what became of it: a restart that goes on from where this reading is hands it to the newer request. */
  onEvent: (event: SpeakerEvent) => void;
  /** The words it was asked to say, by caption: a restart that only adds to them is appended, never said again. */
  segments: readonly string[];
  /** The reply this reading is of (`SpeakRequest.key`), when it said. */
  readonly key: string | undefined;
  /** What is still to be handed to the machine, in order. */
  todo: Piece[];
  /** The stream the lines below were handed to. */
  via: StreamView | undefined;
  /** That stream's id for each line → the line. */
  readonly lines: Map<number, Line>;
  /** The lines (of `via`) whose first sound has arrived: a line begun is never taken back. */
  readonly begun: Set<number>;
  /** Where the ears last were: a line of `via`, and the end of the word sounding in that line's own text. */
  at: { readonly line: number; readonly charEnd: number } | undefined;
  /** Any sound of this reading was heard. */
  heard: boolean;
  /** A line was skipped (the machine failed to make it for a reason other than its voice being gone). */
  skipped: boolean;
  /** Ticks to wait before handing anything over again (the machine's queue was full). */
  hold: number;
  /** `onWaiting(true)` was told and not yet cleared. */
  waiting: boolean;
  caption: number;
  /** Lines of a later caption whose sound is here and not yet heard, in order: each is told when the ears reach it. */
  arrived: { readonly line: number; readonly caption: number }[];
  /** Stream line id → its words in order, as the pieces' captions arrive. */
  timed: LineTimings;
  stopTick: (() => void) | null;
  stopWaiting: (() => void) | null;
}

const setTimeoutClock = (fn: () => void, ms: number): (() => void) => {
  const timer = setTimeout(fn, ms);
  return () => clearTimeout(timer);
};

const setIntervalClock = (tick: () => void, ms: number): (() => void) => {
  const timer = setInterval(tick, ms);
  return () => clearInterval(timer);
};

/** The words of `line` after `charEnd`, as a piece of its caption; `undefined` when nothing is left. */
const restOf = (line: Line, charEnd: number): Piece | undefined => {
  const rest = line.text.slice(charEnd);
  const text = rest.trimStart();
  if (text === '') return undefined;
  return { caption: line.caption, start: line.start + charEnd + (rest.length - text.length), text };
};

export function createMachineSpeaker(deps: MachineSpeakerDeps): MachineSpeaker {
  const every = deps.every ?? setIntervalClock;
  const after = deps.after ?? setTimeoutClock;
  let current: Reading | null = null;
  /** Readings asked for while one was being said: each begins, whole, when the one before it ends. Only a stop empties it. */
  const queued: { readonly request: SpeakRequest; readonly onEvent: (event: SpeakerEvent) => void }[] = [];
  const wordListeners = new Set<(word: SpokenWord) => void>();

  /** The reading is no longer waiting for sound: the panel stops saying it is catching up (only if it was told so). */
  const settleWaiting = (reading: Reading): void => {
    reading.stopWaiting?.();
    reading.stopWaiting = null;
    if (!reading.waiting) return;
    reading.waiting = false;
    deps.onWaiting?.(false);
  };

  const finish = (reading: Reading, event: SpeakerEvent, hush: 'none' | 'flush' | 'person'): void => {
    if (current !== reading) return;
    current = null;
    reading.stopTick?.();
    settleWaiting(reading);
    if (hush === 'person') deps.stream()?.interrupt();
    else if (hush === 'flush') deps.stream()?.hush();
    deps.onActive?.(false);
    reading.onEvent(event);
    beginNext();
  };

  const heardWord = (): HeardWord | undefined => {
    const reading = current;
    const at = reading === null ? undefined : deps.player.position?.();
    if (reading === null || at === undefined) return undefined;
    const line = reading.lines.get(at.id);
    const sounding = reading.timed.at(at.id, at.samples);
    if (line === undefined || sounding === undefined) return undefined;
    return { caption: line.caption, line: at.id, ...sounding, charEnd: line.start + sounding.charEnd };
  };

  /**
   * The stream the lines went to is gone (or replaced): its sound will never come. What was heard stays heard; the rest goes back
   * to the front of what is still to say: the line the ears were in from the word after the last one heard, the later lines whole.
   * Where the ears were is not known, a line that had begun counts as heard.
   */
  const rehome = (reading: Reading, stream: StreamView | undefined): void => {
    const back: Piece[] = [];
    const at = reading.at !== undefined && reading.lines.has(reading.at.line) ? reading.at : undefined;
    for (const id of [...reading.lines.keys()].sort((a, b) => a - b)) {
      const line = reading.lines.get(id);
      if (line === undefined) continue;
      if (at === undefined) {
        if (!reading.begun.has(id)) back.push(line);
      } else if (id === at.line) {
        const rest = restOf(line, at.charEnd);
        if (rest !== undefined) back.push(rest);
      } else if (id > at.line) back.push(line);
    }
    reading.todo = [...back.map(({ caption, start, text }) => ({ caption, start, text })), ...reading.todo];
    reading.lines.clear();
    reading.begun.clear();
    reading.at = undefined;
    reading.arrived = [];
    reading.timed = createLineTimings();
    reading.hold = 0;
    reading.via = stream;
  };

  /** Hands the next lines to the stream, up to the window. Nothing while there is no stream or the machine's queue was just full. */
  const feed = (reading: Reading): void => {
    const stream = deps.stream();
    if (stream !== reading.via) rehome(reading, stream);
    if (stream === undefined || reading.hold > 0) return;
    let open = [...reading.lines.values()].filter(line => !line.finished).length;
    while (open < READING_WINDOW) {
      const piece = reading.todo[0];
      if (piece === undefined) return;
      const made = stream.speak(piece.text);
      // The stream takes nothing (it is over and the session has not yet replaced it): the piece waits for the next one.
      if (made.length === 0) return;
      reading.todo.shift();
      // The pieces are the words cut at spaces and joined by one space again: each starts after the pieces before it and their space.
      let start = piece.start;
      for (const line of made) {
        reading.lines.set(line.id, { caption: piece.caption, start, text: line.text, finished: false });
        start += line.text.length + 1;
        open += 1;
      }
    }
  };

  /** The machine's queue was full at line `id`: it and the later lines of the reading go back to wait, in order, and are offered again shortly. */
  const requeue = (reading: Reading, id: number): void => {
    const later = [...reading.lines.keys()]
      .filter(each => each >= id && !reading.begun.has(each))
      .sort((a, b) => a - b);
    const back = later.flatMap(each => {
      const line = reading.lines.get(each);
      return line === undefined ? [] : [{ caption: line.caption, start: line.start, text: line.text }];
    });
    for (const each of later) reading.lines.delete(each);
    // The refused line never reached the machine's queue; the later ones may have: they are taken back so the order holds.
    const queued = later.filter(each => each !== id);
    if (queued.length > 0) reading.via?.drop(queued);
    reading.todo = [...back, ...reading.todo];
    reading.hold = REQUEUE_TICKS;
  };

  /** Names the caption the ears are in now: the newest one whose sound has begun to play (all of them once everything `played`). */
  const follow = (reading: Reading, played = false): void => {
    const at = deps.player.position?.();
    const begun = (line: number): boolean =>
      played || (at !== undefined && (line < at.id || (line === at.id && at.samples > 0)));
    let now: number | undefined;
    for (let next = reading.arrived[0]; next !== undefined && begun(next.line); next = reading.arrived[0]) {
      now = next.caption;
      reading.arrived.shift();
    }
    if (now === undefined || now === reading.caption) return;
    reading.caption = now;
    reading.onEvent({ type: 'segment', index: now });
  };

  /** Everything was handed over, all its sound arrived and the player has played it: the reading is over. */
  const settle = (reading: Reading): void => {
    if (reading.todo.length > 0 || [...reading.lines.values()].some(line => !line.finished)) return;
    if (deps.player.remainingMs() > 0) return;
    follow(reading, true);
    finish(reading, reading.heard || !reading.skipped ? { type: 'end' } : { type: 'error', reason: 'failed' }, 'none');
  };

  /** The reading that was asked for next begins now, behind what was said (nothing was hushed for it). */
  function beginNext(): void {
    const next = queued.shift();
    if (next !== undefined) begin(next.request, next.onEvent);
  }

  /** What a reading says when the machine's voice is gone: the phone's voice may take it (`unavailable`) only when the call allows it. */
  const goneReason = (heard: boolean): 'unavailable' | 'failed' =>
    heard || deps.deviceMayRead?.() === false ? 'failed' : 'unavailable';

  /** Starts a reading now: nothing is being said. */
  function begin(request: SpeakRequest, onEvent: (event: SpeakerEvent) => void): void {
    const todo = request.segments.flatMap((text, caption) => (text.trim() === '' ? [] : [{ caption, start: 0, text }]));
    // Gone is the machine's voice being absent. No stream right now is a reconnect, not a gone voice: the reading waits for it.
    if (deps.replyState() === 'absent' || todo.length === 0) {
      onEvent({ type: 'error', reason: todo.length === 0 ? 'unavailable' : goneReason(false) });
      beginNext();
      return;
    }
    const reading: Reading = {
      onEvent,
      segments: request.segments,
      key: request.key,
      todo,
      via: undefined,
      lines: new Map(),
      begun: new Set(),
      at: undefined,
      heard: false,
      skipped: false,
      hold: 0,
      waiting: false,
      caption: -1,
      arrived: [],
      timed: createLineTimings(),
      stopTick: null,
      stopWaiting: null,
    };
    current = reading;
    feed(reading);
    // The word sounding now, told when it changes (what marks the words said on the page); the next lines; and the end.
    let told = -1;
    let toldLine = -1;
    reading.stopTick = every(() => {
      if (current !== reading) return;
      if (deps.replyState() === 'absent') {
        // The voice went while the reading waited: the device reads it if none of it was heard.
        finish(reading, { type: 'error', reason: goneReason(reading.heard) }, 'flush');
        return;
      }
      const heard = heardWord();
      if (heard !== undefined) {
        const line = reading.lines.get(heard.line);
        if (line !== undefined) reading.at = { line: heard.line, charEnd: heard.charEnd - line.start };
      }
      follow(reading);
      if (reading.hold > 0) reading.hold -= 1;
      feed(reading);
      settle(reading);
      if (current !== reading || heard === undefined || (heard.word === told && heard.line === toldLine)) return;
      told = heard.word;
      toldLine = heard.line;
      // The page marks the words of the NEWEST reading: while an older one is still being said and a newer one waits, nothing is marked.
      if (queued.length === 0)
        for (const listener of [...wordListeners]) listener({ segment: heard.caption, charEnd: heard.charEnd });
    }, TICK_MS);
    // No sound yet: the reading waits (behind what is queued) and the panel says so. It never moves to another voice.
    reading.stopWaiting = after(() => {
      reading.stopWaiting = null;
      if (current !== reading || reading.heard) return;
      reading.waiting = true;
      deps.onWaiting?.(true);
    }, CATCHING_UP_MS);
    deps.onActive?.(true);
  }

  return {
    supported: true,
    voices: () => [],
    onWord: heard => {
      wordListeners.add(heard);
      return () => {
        wordListeners.delete(heard);
      };
    },
    unlock: () => undefined,
    speak(request: SpeakRequest, onEvent) {
      // A reading asked for while another is being said waits behind it, whole: nothing is hushed for it.
      if (current === null) begin(request, onEvent);
      else if (request.restarts === true && current.key === request.key) {
        const kept = current.segments;
        if (request.segments.length >= kept.length && kept.every((text, index) => request.segments[index] === text)) {
          // The same reply's words, asked for again with more of them: what is being said goes on, from the first block not yet heard.
          // Nothing already handed to the machine is handed over twice; the new blocks follow it, and the newer request is told the rest.
          const extra = request.segments
            .slice(kept.length)
            .flatMap((text, offset) => (text.trim() === '' ? [] : [{ caption: kept.length + offset, start: 0, text }]));
          current.todo.push(...extra);
          current.segments = request.segments;
          current.onEvent = onEvent;
        } else {
          // Other words of the same reply: they take the place of the one being said (hushed), ahead of what was queued behind it.
          queued.unshift({ request, onEvent });
          finish(current, { type: 'stopped' }, 'flush');
        }
      } else if (
        request.restarts === true &&
        request.key !== undefined &&
        queued.some(each => each.request.key === request.key)
      ) {
        // The same reply, asked for again while it still waits behind another reading: it takes the queued one's place, and what is
        // being said is not hushed for it (nothing of this reply was said yet, so nothing is said twice).
        const at = queued.findIndex(each => each.request.key === request.key);
        queued[at] = { request, onEvent };
      } else queued.push({ request, onEvent });
    },
    stop(reason) {
      // A stop is for everything the voice had to say: the queue goes with the reading being said.
      queued.length = 0;
      if (current !== null) finish(current, { type: 'stopped' }, reason === 'person' ? 'person' : 'flush');
    },
    onWords(words) {
      const reading = current;
      if (reading === null || !reading.lines.has(words.id)) return;
      reading.timed.add(words);
    },
    heardWord,
    onStreamCut(heard) {
      const reading = current;
      if (reading === null) return;
      // A line counts as begun only if sound of it was heard: one still inside the playback lead is read again with the later lines.
      reading.at = undefined;
      for (const id of reading.lines.keys()) {
        if (id <= heard.through) continue;
        if (heard.into?.id !== id || heard.into.samples <= 0) {
          reading.begun.delete(id);
          continue;
        }
        const sounding = reading.timed.at(id, heard.into.samples);
        if (sounding !== undefined) reading.at = { line: id, charEnd: sounding.charEnd };
      }
      rehome(reading, undefined);
    },
    onSpeech(event) {
      const reading = current;
      const line = reading?.lines.get(event.id);
      if (reading === null || line === undefined) return;
      if (event.event === 'started') {
        reading.heard = true;
        reading.begun.add(event.id);
        settleWaiting(reading);
        // The first caption is heard as it arrives; a later one's sound is here up to two seconds before it plays.
        if (reading.caption !== -1 && deps.player.position?.() !== undefined)
          reading.arrived.push({ line: event.id, caption: line.caption });
        else if (line.caption !== reading.caption) {
          reading.caption = line.caption;
          reading.onEvent({ type: 'segment', index: line.caption });
        }
      } else if (event.event === 'failed') {
        if (isVoiceGone(event.code)) {
          // The machine's voice is gone: another voice may read it all if nothing was heard, else the rest is not said.
          finish(reading, { type: 'error', reason: goneReason(reading.heard) }, 'flush');
          return;
        }
        if (event.code === QUEUE_FULL) requeue(reading, event.id);
        else {
          // This line could not be made: it alone is skipped, never read by another voice; the rest of the reading plays.
          reading.lines.delete(event.id);
          reading.skipped = true;
          feed(reading);
        }
        settle(reading);
      } else {
        line.finished = true;
        feed(reading);
      }
    },
  };
}
