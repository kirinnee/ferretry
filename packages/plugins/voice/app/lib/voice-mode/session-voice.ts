/**
 * WHOSE VOICE READS A CALL: ONE VOICE, ALWAYS (also on a computer too slow to speak). Decided ONCE, before the first sound, and kept for
 * the whole call across every stream it opens. The person's own choice (Settings, `phone`) stands above it.
 *
 * THE COMPUTER SAYS IT, on the stream (`reply`, with `replyWhy` for a reason), and nobody guesses:
 *   - `ready`, or a voice that is being installed (it speaks as soon as it is there): the computer's voice;
 *   - `absent`: this device's own voice, with the reason (none installed, too slow to speak without gaps, no memory for it, did not start);
 *   - still `loading`: nothing is decided, and the first line waits. It does not wait for long: a computer known to be slow that is being
 *     measured again has the call at once only if it is through ({@link SessionVoice.lineWaits}), any other within {@link LOAD_LIMIT_MS}.
 *     Past that the reason is `late`, never `not_started`: nothing failed, nothing is remembered, and the next call asks again.
 * A device that cannot play the computer's sound at all reads the call too, as long as none of it was heard.
 *
 * AFTER THE DECISION NOTHING MOVES IT. A computer's voice that breaks speaks nothing: the text stays in the chat, `onBroken` says so once,
 * and the next message tries it again (the first line it says ends the sentence). Late sound waits ("Catching up…").
 *
 * ONLY A VOICE THAT STAYS ON THIS DEVICE is taken by itself (`findVoice`); with none the replies stay text, and the page says so.
 */
import type { ReplyState, ReplyWhy } from '../../../contract/index.ts';
import type { SpeechLineEvent } from '../stream/voice-stream.ts';
import { isVoiceGone, REPLY_NO_ROOM } from './machine-speaker.ts';

/**
 * The longest the first line waits for the computer's voice to load before this device has the call. The longest honest load measured:
 * 9.4 s on one processor, with its files not in memory and speech recognition loading beside it (2.4 s alone, 2.0 s with the files in
 * memory). Nobody waits longer than this for a first word, however slow the disk.
 */
export const LOAD_LIMIT_MS = 10_000;

/** Why this device's own voice reads the call. */
type DeviceReason = Exclude<ReplyWhy, 'installing'> | 'late' | 'no_decoder';

/** This device has the call. `mute`: it has no voice that keeps the text here, so the replies stay text. */
export interface DeviceCall {
  readonly why: DeviceReason;
  readonly mute: boolean;
}

export interface SessionVoiceDeps {
  /** Told once when the computer's voice stops working in its call (a code, never words), and `false` when it speaks again. */
  readonly onBroken: (broken: boolean, reason?: string) => void;
  /** Told once when this device has the call, and `null` when that is taken back ({@link SessionVoice.again}). */
  readonly onDevice: (call: DeviceCall | null) => void;
  /** Whether this device has a voice of its own to read with; a browser that is still loading its voices answers a moment later. */
  readonly findVoice: (found: (has: boolean) => void) => void;
  /** Runs `fn` once after `ms` unless the returned function is called first. */
  readonly after: (fn: () => void, ms: number) => () => void;
}

export interface SessionVoice {
  /** Whether the decision is made. */
  decided(): boolean;
  /** Calls `fn` once, when the decision is made. Returns how to stop waiting. */
  whenDecided(fn: () => void): () => void;
  /**
   * Whose voice reads now (`machine` too while nothing is decided). `phone`: the person chose the phone's voice. `decoderFailed`: this
   * device cannot play the machine's sound, and none of it was heard.
   */
  reading(input: { readonly phone: boolean; readonly decoderFailed: boolean }): 'machine' | 'device';
  /** This device's call, when it has it. */
  device(): DeviceCall | undefined;
  /** A line is there to be said, and nothing is decided. */
  lineWaits(): void;
  /** Feed every reply state of the stream here. */
  onReply(state: ReplyState, why?: ReplyWhy): void;
  /** Feed every `onSpeech` event of the stream here. */
  onSpeech(event: SpeechLineEvent): void;
  /** This device's own voice has begun to read: from now on it is this call's. */
  deviceBegan(): void;
  /** The person wants the computer's voice after all: decided anew, unless this device has begun to read. */
  again(): boolean;
  /** The call is over: nothing is waited for any more. */
  end(): void;
}

export function createSessionVoice(deps: SessionVoiceDeps): SessionVoice {
  let locked: 'machine' | 'device' | undefined;
  let device: DeviceCall | undefined;
  /** This device has the call, and its voice is being looked for. */
  let choosing = false;
  let state: ReplyState | undefined;
  let why: ReplyWhy | undefined;
  let lineIsWaiting = false;
  let stopLimit: (() => void) | undefined;
  let broken = false;
  let installing = false;
  let began = false;
  const waiters = new Set<() => void>();
  const lock = (voice: 'machine' | 'device'): void => {
    locked = voice;
    stopLimit?.();
    stopLimit = undefined;
    const now = [...waiters];
    waiters.clear();
    for (const fn of now) fn();
  };
  const toDevice = (reason: DeviceReason): void => {
    choosing = true;
    deps.findVoice(has => {
      if (!choosing) return;
      choosing = false;
      device = { why: reason, mute: !has };
      lock('device');
      deps.onDevice(device);
    });
  };
  const choose = (): void => {
    if (locked !== undefined || choosing) return;
    if (state === 'ready' || why === 'installing') lock('machine');
    else if (state === 'absent') toDevice(why ?? 'not_started');
    else if (state === 'loading' && lineIsWaiting) {
      if (why === 'too_slow') toDevice('too_slow');
      else
        stopLimit ??= deps.after(() => {
          if (locked === undefined && !choosing) toDevice('late');
        }, LOAD_LIMIT_MS);
    }
  };
  const breaks = (reason: string): void => {
    if (locked !== 'machine' || broken) return;
    broken = true;
    deps.onBroken(true, installing ? 'installing' : reason);
  };
  return {
    decided: () => locked !== undefined,
    whenDecided: fn => {
      waiters.add(fn);
      return () => void waiters.delete(fn);
    },
    reading: ({ phone, decoderFailed }) => {
      if (phone) return 'device';
      if (decoderFailed && locked !== 'device' && !choosing) toDevice('no_decoder');
      return locked === 'device' ? 'device' : 'machine';
    },
    device: () => device,
    lineWaits: () => {
      lineIsWaiting = true;
      choose();
    },
    onReply: (next, reason) => {
      state = next;
      why = reason;
      installing = reason === 'installing';
      choose();
      if (next === 'absent') breaks('reply_absent');
    },
    onSpeech: event => {
      if (event.event === 'failed' && isVoiceGone(event.code)) {
        // The stream's `absent` came first and knows no reason; the line that failed does.
        if (broken && !installing && event.code === REPLY_NO_ROOM) deps.onBroken(true, REPLY_NO_ROOM);
        else breaks(event.code ?? 'reply_voice_absent');
      } else if (event.event === 'started' && broken) {
        broken = false;
        deps.onBroken(false);
      }
    },
    deviceBegan: () => {
      began = true;
    },
    again: () => {
      if (locked !== 'device' || began) return false;
      locked = undefined;
      device = undefined;
      state = undefined;
      why = undefined;
      lineIsWaiting = false;
      deps.onDevice(null);
      return true;
    },
    end: () => {
      stopLimit?.();
      stopLimit = undefined;
    },
  };
}

/** How long a browser that has shown no voice yet is given to load them, and how often it is asked. */
const VOICES_LIMIT_MS = 1_000;
const VOICES_EVERY_MS = 100;

/** Whether there is a voice that stays on this device, asked again for a moment: browsers load their voices late. */
export function findLocalVoice(
  has: () => boolean,
  after: SessionVoiceDeps['after'],
  found: (has: boolean) => void,
): void {
  const look = (left: number): void => {
    if (has()) found(true);
    else if (left <= 0) found(false);
    else after(() => look(left - VOICES_EVERY_MS), VOICES_EVERY_MS);
  };
  look(VOICES_LIMIT_MS);
}

/** What the page says when this device reads the call, or cannot. The computer is named by the name the person gave it. */
export function deviceCallSentence(machine: string, { why, mute }: DeviceCall): string {
  const reason = {
    not_installed: `${machine} has no reply voice installed.`,
    too_slow: `${machine} is too slow to read aloud without gaps.`,
    not_started: `${machine}'s voice did not start.`,
    no_memory: `There is not enough free memory on ${machine} for its voice.`,
    // Nothing failed: it is still loading, and the next call finds it there.
    late: `${machine}'s voice took too long to start.`,
    no_decoder: `This device cannot play ${machine}'s voice.`,
  }[why];
  return mute
    ? `${reason} This device has no voice of its own, so the replies stay text.`
    : `${reason} This device's own voice reads this call.`;
}

/** Whether a reading or a live line has waited for its first sound: one flag for the status sentence. */
export interface WaitingMeter {
  readonly reading: (waiting: boolean) => void;
  readonly lines: (waiting: boolean) => void;
  /** A stream is going away: nothing is waited for any more. */
  readonly clear: () => void;
}

export function createWaitingMeter(show: (waiting: boolean) => void): WaitingMeter {
  const waiting = { reading: false, lines: false };
  const tell = (): void => show(waiting.reading || waiting.lines);
  return {
    reading: now => {
      waiting.reading = now;
      tell();
    },
    lines: now => {
      waiting.lines = now;
      tell();
    },
    clear: () => {
      waiting.reading = false;
      waiting.lines = false;
      tell();
    },
  };
}
