/**
 * THE MACHINE'S REPLY VOICE AS A SPEAKER. A `SpeakerPort` over the voice stream: the reading controller hands it the
 * captions of a reply (the `<voice>` lines), each is sent to the machine to be spoken in Kokoro, and the sound comes back
 * down the same stream into the player. Voice mode attaches it to the page's read-aloud controller for as long as it is on,
 * so Auto-read, the chip and "stop" all work on it as they do on the device's own voice.
 *
 * WHAT IT TELLS THE CONTROLLER
 *
 *   - `unavailable` BEFORE any sound was heard, whether the machine has no reply voice or it failed on the first line: the
 *     controller then reads the same words in the device's own voice, so a reply is never silent and never said twice.
 *   - `failed` AFTER sound was heard: the person heard its start, so it is not read again by another voice.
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
import { STREAM_SAMPLE_RATE } from '../../../contract/index.ts';

export interface MachineSpeakerDeps {
  /** The open stream, once there is one. */
  readonly stream: () => Pick<VoiceStreamHandle, 'speak' | 'hush' | 'interrupt'> | undefined;
  /** Where the machine's reply voice is; `undefined` before the stream said. */
  readonly replyState: () => ReplyState | undefined;
  /** `position` is what tells which word is sounding; without it no word is ever named. */
  readonly player: Pick<ReplyPlayer, 'remainingMs'> & Partial<Pick<ReplyPlayer, 'position'>>;
  /** Told when the machine's voice starts and stops being the one reading, so the panel knows whose sound is on. */
  readonly onActive?: (active: boolean) => void;
  /** Runs `tick` every `ms` until the returned function is called. A suite supplies its own clock. */
  readonly every?: (tick: () => void, ms: number) => () => void;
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

/** One word of a line: where its sound starts and where its text ends in the line. */
interface Timed {
  readonly startMs: number;
  readonly charEnd: number;
}

/**
 * How long a reading may wait for its first sound before the device's own voice reads it instead. Measured: the first sound
 * comes 0.4 to 0.6 s after a line is sent; a reply voice stuck loading would otherwise leave the reading pending for ever.
 */
const FIRST_SOUND_LIMIT_MS = 8_000;

/** How often a finished line is checked for having been heard to its end. */
const DRAIN_CHECK_MS = 100;

/** How often the word sounding now is read off the player, for whoever marks the words said. */
const WORD_CHECK_MS = 100;

interface Reading {
  readonly onEvent: (event: SpeakerEvent) => void;
  /** Stream line id → the caption it belongs to. */
  readonly captions: ReadonlyMap<number, number>;
  readonly pending: Set<number>;
  heard: boolean;
  caption: number;
  /** Stream line id → its words in order, as the pieces' captions arrive. */
  readonly timed: Map<number, { readonly offsets: Set<number>; readonly words: Timed[] }>;
  stopDrain: (() => void) | null;
  stopWords: (() => void) | null;
  stopFirstSound: (() => void) | null;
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

  const finish = (reading: Reading, event: SpeakerEvent, hush: 'none' | 'flush' | 'person'): void => {
    if (current !== reading) return;
    current = null;
    reading.stopDrain?.();
    reading.stopWords?.();
    reading.stopFirstSound?.();
    if (hush === 'person') deps.stream()?.interrupt();
    else if (hush === 'flush') deps.stream()?.hush();
    deps.onActive?.(false);
    reading.onEvent(event);
  };

  const heardWord = (): HeardWord | undefined => {
    const reading = current;
    const at = reading === null ? undefined : deps.player.position?.();
    if (reading === null || at === undefined) return undefined;
    const caption = reading.captions.get(at.id);
    const words = reading.timed.get(at.id)?.words;
    if (caption === undefined || words === undefined || words.length === 0) return undefined;
    const ms = (at.samples / STREAM_SAMPLE_RATE) * 1000;
    let word = 0;
    for (const [index, each] of words.entries()) if (each.startMs <= ms) word = index;
    return { caption, line: at.id, word, charEnd: words[word]?.charEnd ?? 0 };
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
      if (stream === undefined || deps.replyState() === 'absent') {
        onEvent({ type: 'error', reason: 'unavailable' });
        return;
      }
      const captions = new Map<number, number>();
      request.segments.forEach((segment, index) => {
        for (const line of stream.speak(segment)) captions.set(line.id, index);
      });
      if (captions.size === 0) {
        onEvent({ type: 'error', reason: 'unavailable' });
        return;
      }
      const reading: Reading = {
        onEvent,
        captions,
        pending: new Set(captions.keys()),
        heard: false,
        caption: -1,
        timed: new Map(),
        stopDrain: null,
        stopWords: null,
        stopFirstSound: null,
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
      // No sound in time: the machine's voice is stuck, so nothing was heard and the device's own voice may read it all.
      reading.stopFirstSound = after(
        () => finish(reading, { type: 'error', reason: 'unavailable' }, 'flush'),
        FIRST_SOUND_LIMIT_MS,
      );
      deps.onActive?.(true);
    },
    stop(reason) {
      if (current !== null) finish(current, { type: 'stopped' }, reason === 'person' ? 'person' : 'flush');
    },
    onWords(words) {
      const reading = current;
      if (reading === null || !reading.captions.has(words.id)) return;
      const line = reading.timed.get(words.id) ?? { offsets: new Set<number>(), words: [] };
      reading.timed.set(words.id, line);
      // A piece's caption can repeat (a unit is sent again, or two pieces share one): each is counted once.
      if (line.offsets.has(words.offset)) return;
      line.offsets.add(words.offset);
      const ends = [...words.text.matchAll(/\S+/gu)].map(match => (match.index ?? 0) + match[0].length);
      words.wordsMs.forEach((startMs, index) => {
        line.words.push({ startMs, charEnd: words.offset + (ends[index] ?? words.text.length) });
      });
    },
    heardWord,
    onSpeech(event) {
      const reading = current;
      const caption = reading?.captions.get(event.id);
      if (reading === null || caption === undefined) return;
      if (event.event === 'started') {
        reading.heard = true;
        reading.stopFirstSound?.();
        reading.stopFirstSound = null;
        if (caption !== reading.caption) {
          reading.caption = caption;
          reading.onEvent({ type: 'segment', index: caption });
        }
      } else if (event.event === 'failed') {
        // Nothing was heard: another voice may read it all. Something was: the rest is dropped, never read again.
        finish(reading, { type: 'error', reason: reading.heard ? 'failed' : 'unavailable' }, 'flush');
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
