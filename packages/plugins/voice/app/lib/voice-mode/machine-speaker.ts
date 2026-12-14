/**
 * THE MACHINE'S REPLY VOICE AS A SPEAKER. A `SpeakerPort` over the voice stream: the reading controller hands it the
 * captions of a reply (the `<voice>` lines), each is sent to the machine to be spoken in Kokoro, and the sound comes back
 * down the same stream into the player. Voice mode attaches it to the page's read-aloud controller for as long as it is on,
 * so Auto-read, the chip and "stop" all work on it as they do on the device's own voice.
 *
 * ONE VOICE. Late sound never switches voice: a reading whose first sound is slow (it waits behind speech already queued, at the
 * downlink's 1x pace) just waits, and `onWaiting` tells the panel to say it is catching up. The device's own voice reads a reading
 * only when the machine's voice is GONE.
 *
 * WHAT IT TELLS THE CONTROLLER
 *
 *   - `unavailable` BEFORE any sound was heard, only when the machine's voice is gone (no reply voice, or a line failed with
 *     `reply_voice_absent` / `reply_voice_slow`): the controller then reads the same words in the device's own voice.
 *   - `failed` for any other refusal (`queue_full`, `reply_voice_failed`), and for any failure AFTER sound was heard: the reading is
 *     skipped, never read again by another voice, and its lines not yet begun are dropped (live lines keep playing). A stream that
 *     is merely not open right now (a reconnect) is not gone either: that reading is told `failed` too.
 *   - `segment` when a caption's first sound arrives, `end` once all of it has arrived AND been played, `stopped` after
 *     `stop()` (the person's own "stop", or barge-in).
 *
 * `stop()` silences the player and tells the machine to drop what it has not yet spoken. When it is the PERSON who stopped (the
 * reason says so), it also tells where their ears were, so the ferret can be told what was heard; any other stop (a reading
 * replaced, the tab going to the background) is a plain hush. Nothing here keeps the words.
 */
import type { ReplyState } from '../../../contract/index.ts';
import type { SpeakerEvent, SpeakerPort, SpeakRequest, SpokenWord } from '../voice-chat/ports.ts';
import type { LineWordsEvent, ReplyPlayer, SpeechLineEvent, VoiceStreamHandle } from '../stream/voice-stream.ts';
import { createLineTimings, type LineTimings } from './line-timings.ts';

export interface MachineSpeakerDeps {
  /** The open stream, once there is one. */
  readonly stream: () => Pick<VoiceStreamHandle, 'speak' | 'hush' | 'interrupt' | 'drop'> | undefined;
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

/** A line the machine said it cannot make at all (its voice is gone), as opposed to one it refused or failed to make. */
export const isVoiceGone = (code: string | undefined): boolean =>
  code === 'reply_voice_absent' || code === 'reply_voice_slow';

/** How often a finished line is checked for having been heard to its end. */
const DRAIN_CHECK_MS = 100;

/** How often the word sounding now is read off the player, for whoever marks the words said. */
const WORD_CHECK_MS = 100;

interface Reading {
  readonly onEvent: (event: SpeakerEvent) => void;
  /** Stream line id → the caption it belongs to. */
  readonly captions: ReadonlyMap<number, number>;
  /** Stream line id → where that piece starts in its caption: a piece's word positions are its own, so the mark adds this. */
  readonly starts: ReadonlyMap<number, number>;
  readonly pending: Set<number>;
  heard: boolean;
  /** The lines whose first sound has arrived: a line begun is never taken back. */
  readonly begun: Set<number>;
  /** `onWaiting(true)` was told and not yet cleared. */
  waiting: boolean;
  caption: number;
  /** Stream line id → its words in order, as the pieces' captions arrive. */
  readonly timed: LineTimings;
  stopDrain: (() => void) | null;
  stopWords: (() => void) | null;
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

export function createMachineSpeaker(deps: MachineSpeakerDeps): MachineSpeaker {
  const every = deps.every ?? setIntervalClock;
  const after = deps.after ?? setTimeoutClock;
  let current: Reading | null = null;
  const wordListeners = new Set<(word: SpokenWord) => void>();

  /** The reading is no longer waiting for sound: the panel stops saying it is catching up (only if it was told so). */
  const settleWaiting = (reading: Reading): void => {
    reading.stopWaiting?.();
    reading.stopWaiting = null;
    if (!reading.waiting) return;
    reading.waiting = false;
    deps.onWaiting?.(false);
  };

  const finish = (reading: Reading, event: SpeakerEvent, hush: 'none' | 'flush' | 'person' | 'drop'): void => {
    if (current !== reading) return;
    current = null;
    reading.stopDrain?.();
    reading.stopWords?.();
    settleWaiting(reading);
    if (hush === 'person') deps.stream()?.interrupt();
    else if (hush === 'flush') deps.stream()?.hush();
    // Only this reading's lines are taken back: a live line playing beside it goes on.
    else if (hush === 'drop') deps.stream()?.drop([...reading.captions.keys()].filter(id => !reading.begun.has(id)));
    deps.onActive?.(false);
    reading.onEvent(event);
  };

  const heardWord = (): HeardWord | undefined => {
    const reading = current;
    const at = reading === null ? undefined : deps.player.position?.();
    if (reading === null || at === undefined) return undefined;
    const caption = reading.captions.get(at.id);
    const sounding = reading.timed.at(at.id, at.samples);
    if (caption === undefined || sounding === undefined) return undefined;
    return { caption, line: at.id, ...sounding, charEnd: (reading.starts.get(at.id) ?? 0) + sounding.charEnd };
  };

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
      if (current !== null) finish(current, { type: 'stopped' }, 'flush');
      const stream = deps.stream();
      // Gone is the machine's voice being absent. No stream right now is a reconnect, not a gone voice: this reading is skipped.
      if (deps.replyState() === 'absent') {
        onEvent({ type: 'error', reason: 'unavailable' });
        return;
      }
      if (stream === undefined) {
        onEvent({ type: 'error', reason: 'failed' });
        return;
      }
      const captions = new Map<number, number>();
      const starts = new Map<number, number>();
      request.segments.forEach((segment, index) => {
        // The pieces are the segment cut at spaces and joined by one space again: each starts after the pieces before it and their space.
        let start = 0;
        for (const line of stream.speak(segment)) {
          captions.set(line.id, index);
          starts.set(line.id, start);
          start += line.text.length + 1;
        }
      });
      if (captions.size === 0) {
        onEvent({ type: 'error', reason: 'unavailable' });
        return;
      }
      const reading: Reading = {
        onEvent,
        captions,
        starts,
        pending: new Set(captions.keys()),
        heard: false,
        begun: new Set(),
        waiting: false,
        caption: -1,
        timed: createLineTimings(),
        stopDrain: null,
        stopWords: null,
        stopWaiting: null,
      };
      current = reading;
      // The word sounding now, told when it changes (what marks the words said on the page).
      let told = -1;
      let toldLine = -1;
      reading.stopWords = every(() => {
        if (current !== reading) return;
        const heard = heardWord();
        if (heard === undefined || (heard.word === told && heard.line === toldLine)) return;
        told = heard.word;
        toldLine = heard.line;
        for (const listener of [...wordListeners]) listener({ segment: heard.caption, charEnd: heard.charEnd });
      }, WORD_CHECK_MS);
      // No sound yet: the reading waits (behind what is queued) and the panel says so. It never moves to another voice.
      reading.stopWaiting = after(() => {
        reading.stopWaiting = null;
        if (current !== reading || reading.heard) return;
        reading.waiting = true;
        deps.onWaiting?.(true);
      }, CATCHING_UP_MS);
      deps.onActive?.(true);
    },
    stop(reason) {
      if (current !== null) finish(current, { type: 'stopped' }, reason === 'person' ? 'person' : 'flush');
    },
    onWords(words) {
      const reading = current;
      if (reading === null || !reading.captions.has(words.id)) return;
      reading.timed.add(words);
    },
    heardWord,
    onSpeech(event) {
      const reading = current;
      const caption = reading?.captions.get(event.id);
      if (reading === null || caption === undefined) return;
      if (event.event === 'started') {
        reading.heard = true;
        reading.begun.add(event.id);
        settleWaiting(reading);
        if (caption !== reading.caption) {
          reading.caption = caption;
          reading.onEvent({ type: 'segment', index: caption });
        }
      } else if (event.event === 'failed') {
        // The machine's voice is gone and nothing was heard: another voice may read it all. Anything else (a refused or failed
        // line, or a failure after sound): this reading is skipped and never read by another voice; the machine's voice stays.
        if (isVoiceGone(event.code) && !reading.heard)
          finish(reading, { type: 'error', reason: 'unavailable' }, 'flush');
        else finish(reading, { type: 'error', reason: 'failed' }, isVoiceGone(event.code) ? 'flush' : 'drop');
      } else {
        reading.pending.delete(event.id);
        if (reading.pending.size === 0) {
          // All the sound is here; the reading ends when it has been heard.
          reading.stopDrain = every(() => {
            if (deps.player.remainingMs() <= 0) finish(reading, { type: 'end' }, 'none');
          }, DRAIN_CHECK_MS);
        }
      }
    },
  };
}
