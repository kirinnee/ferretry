/**
 * WHOSE VOICE READS A VOICE-MODE SESSION: one voice for the whole session, never one per reading or per line.
 *
 * It is chosen once, from the first thing the stream says about the machine's reply voice (`ready` or `loading`: the machine's;
 * `absent`: the phone's), and kept across every stream the session opens, so a reopen never resets it. It only ever moves from the
 * machine's voice to the phone's, and only when the machine's voice is GONE: the stream says `absent` (the load failed, or missed its
 * 20 s deadline), a line fails as `reply_voice_absent` or `reply_voice_slow`, or this device cannot decode the machine's sound. It
 * never moves back. Late sound, a refused line (`queue_full`) or a failed one (`reply_voice_failed`) never moves it.
 *
 * The person choosing the phone's voice in Settings is not part of the lock: it wins while it is on and leaves the lock alone.
 *
 * The move is told to `onGone` with its reason (a code, never words), for the caller to log.
 */
import type { ReplyState } from '../../../contract/index.ts';
import type { SpeechLineEvent } from '../stream/voice-stream.ts';
import { isVoiceGone } from './machine-speaker.ts';

export interface SessionVoice {
  /** Whose voice reads now. `phone`: the person chose the phone's voice. `decoderFailed`: this device cannot play the machine's sound. */
  reading(input: { readonly phone: boolean; readonly decoderFailed: boolean }): 'machine' | 'device';
  /** Feed every reply state of the stream here. */
  onReply(state: ReplyState): void;
  /** Feed every `onSpeech` event of the stream here. */
  onSpeech(event: SpeechLineEvent): void;
}

/**
 * `onGone` is told once, when the lock moves from the machine's voice to the phone's because the machine's voice stopped working:
 * why (a code), and whether the status sentence should say so (not when the device's own note already does).
 */
export function createSessionVoice(onGone: (reason: string, say: boolean) => void): SessionVoice {
  let locked: 'machine' | 'device' | undefined;
  const gone = (reason: string, say: boolean): void => {
    const wasMachine = locked === 'machine';
    locked = 'device';
    if (!wasMachine) return;
    onGone(reason, say);
  };
  return {
    reading: ({ phone, decoderFailed }) => {
      if (phone) return 'device';
      // Its own note ("This device cannot play …") says so: the sentence adds nothing.
      if (decoderFailed) gone('decoder_failed', false);
      return locked === 'device' ? 'device' : 'machine';
    },
    onReply: state => {
      if (locked === undefined) locked = state === 'absent' ? 'device' : 'machine';
      else if (state === 'absent') gone('reply_absent', true);
    },
    onSpeech: event => {
      if (event.event === 'failed' && isVoiceGone(event.code)) gone(event.code ?? 'reply_voice_absent', true);
    },
  };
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
