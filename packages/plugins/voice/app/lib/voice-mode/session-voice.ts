/**
 * WHOSE VOICE READS A VOICE-MODE SESSION: ONE VOICE, ALWAYS (owner 2026-12-24: "it always switch between two voices"; lizzette: "the
 * browser's own voice never takes over in the middle; if the good engine is late, wait or stay silent and say so once").
 *
 * The browser's voice (the phone's own: `speechSynthesis`) speaks in voice mode ONLY when
 *   - the person chose it (Settings, `phone`), or
 *   - the machine has NO reply voice installed, or
 *   - this device cannot play the machine's sound at all (`decoderFailed`: the player has no decoder here),
 * decided ONCE, before the first sound of the call, and kept for the whole call across every stream it opens: a reopen never resets
 * it and nothing ever moves it. "Installed" is read from `GET /v1/voice/reply-voice` at the start of the call (`settle`); when that
 * read fails the machine's first word on its reply voice decides instead (`absent`: the phone's), and until one of the two has
 * spoken the machine's voice is the one.
 *
 * A machine that HAS a reply voice installed is never replaced by the browser's. Late sound waits ("Catching up…"). A voice that is
 * BROKEN (the stream says `absent`, a line fails as `reply_voice_absent`, `reply_voice_slow` or `reply_voice_no_room`) speaks nothing: the text stays in the
 * chat, `onBroken` says so once (one plain sentence), and the next message tries the machine's voice again; the first line it
 * says again ends the sentence (`onBroken(false)`). A refused line (`queue_full`) or a failed one (`reply_voice_failed`) is not a broken voice.
 */
import type { ReplyState } from '../../../contract/index.ts';
import type { SpeechLineEvent } from '../stream/voice-stream.ts';
import { isVoiceGone, REPLY_NO_ROOM } from './machine-speaker.ts';

/**
 * How long the call waits for the read of "is a reply voice installed" before it stops waiting and lets the stream's first reply state decide (`settle(undefined)`),
 * and so the longest the first line waits for it (castiel 2026-12-26). Short: a line is not worth more than this to the person.
 */
export const READ_LIMIT_MS = 2_000;

export interface SessionVoice {
  /** Whether the decision is made (the read answered, failed or ran out of time, or the device cannot decode). */
  decided(): boolean;
  /** Calls `fn` once, when the decision is made. Returns how to stop waiting. */
  whenDecided(fn: () => void): () => void;
  /** Whose voice reads now. `phone`: the person chose the phone's voice. `decoderFailed`: this device cannot play the machine's sound. */
  reading(input: { readonly phone: boolean; readonly decoderFailed: boolean }): 'machine' | 'device';
  /**
   * The start of the call: whether the machine has a reply voice installed (`undefined`: the read failed, so the first reply state
   * decides). Decides once; a later call changes nothing.
   */
  settle(installed: boolean | undefined, installing?: boolean): void;
  /** Feed every reply state of the stream here. */
  onReply(state: ReplyState): void;
  /** Feed every `onSpeech` event of the stream here. */
  onSpeech(event: SpeechLineEvent): void;
}

/**
 * `onBroken(true, reason)` is told once when the machine's voice stops working (a code, never words), for the status sentence and the
 * log; `onBroken(false)` when it speaks again.
 */
export function createSessionVoice(onBroken: (broken: boolean, reason?: string) => void): SessionVoice {
  let locked: 'machine' | 'device' | undefined;
  /** The read of "installed" has answered (or failed): from then on the first reply state alone is not what decides. */
  let asked = false;
  let first: ReplyState | undefined;
  let broken = false;
  /** The read said the machine is installing a voice (a first install, or a switch): a broken voice then says it is still installing. */
  let installing = false;
  const waiters = new Set<() => void>();
  const release = (): void => {
    const now = [...waiters];
    waiters.clear();
    for (const fn of now) fn();
  };
  const breaks = (reason: string): void => {
    if (locked !== 'machine' || broken) return;
    broken = true;
    onBroken(true, installing ? 'installing' : reason);
  };
  return {
    decided: () => asked || locked !== undefined,
    whenDecided: fn => {
      waiters.add(fn);
      return () => void waiters.delete(fn);
    },
    reading: ({ phone, decoderFailed }) => {
      if (phone) return 'device';
      // Decided before the first sound: a player with no decoder never hears the machine's voice, so the phone's voice has the call.
      if (decoderFailed) {
        locked = 'device';
        release();
      }
      return locked === 'device' ? 'device' : 'machine';
    },
    settle: (installed, isInstalling = false) => {
      if (asked || locked !== undefined) return;
      asked = true;
      installing = isInstalling;
      if (installed === true) locked = 'machine';
      else if (installed === false) locked = 'device';
      else if (first !== undefined) locked = first === 'absent' ? 'device' : 'machine';
      release();
    },
    onReply: state => {
      first ??= state;
      if (locked === undefined && asked) locked = state === 'absent' ? 'device' : 'machine';
      else if (state === 'absent') breaks('reply_absent');
    },
    onSpeech: event => {
      if (event.event === 'failed' && isVoiceGone(event.code)) {
        // The stream's `absent` came first and knows no reason; the line that failed does.
        if (broken && !installing && event.code === REPLY_NO_ROOM) onBroken(true, REPLY_NO_ROOM);
        else breaks(event.code ?? 'reply_voice_absent');
      }
      else if (event.event === 'started' && broken) {
        broken = false;
        onBroken(false);
      }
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
