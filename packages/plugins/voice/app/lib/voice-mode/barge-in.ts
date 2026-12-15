/**
 * BARGE-IN: has the person started talking over the reply? Pure and total: it is fed the microphone's 40 ms units (exactly
 * what the machine is sent, so a muted person is never heard here) and says, once, when at least {@link BARGE_IN_MS} of
 * speech has been heard while the reply is playing. WHAT FIRING MEANS: sound only. Over the machine's voice it only PAUSES the
 * reply (`barge-confirm.ts`: words stop it, nothing resumes it); the phone's own voice has no words to wait for.
 *
 * WHY 300 ms AND A MOVING FLOOR. A cough, a chair and the tail of the reply's own echo are short or steady; words are
 * neither. The page's own canceller (`echo-canceller.ts`, on top of the browser's) takes the reply out of the microphone and tells
 * each unit how much echo it expects is left (`echo`), so while the reply plays the bar is a multiple of the room's own level (the
 * quietest tenth of the last three seconds, which includes the left-over echo), twice that expected echo, and never lower than
 * {@link MIN_SPEECH_RMS}. A person's voice is several times louder than what is left, so it clears the bar; the left-over does
 * not. `echo` is claimed only on a block where the canceller found its estimate in the microphone; elsewhere it is 0, the bar as without it.
 * Only the person's own speakers and microphone can prove the numbers, so they are measured on a recorded clip here and on the
 * owner's laptop and phone (`docs/voice.md`).
 *
 * Speech is allowed small gaps, as speech has: a quiet stretch shorter than {@link GAP_MS} does not restart the count.
 */
import { UNIT_MS } from '../../../contract/index.ts';

/** How much sound pauses the reply (the machine's voice): the person hears it go quiet at once. */
export const BARGE_IN_MS = 300;
/**
 * How much speech stops the phone's OWN voice. Longer than {@link BARGE_IN_MS}: there are no words to confirm with under it (the
 * machine is sent zeros), so the sound alone must be more than a cough or a click.
 */
export const PHONE_BARGE_IN_MS = 500;
/** The quietest a unit may be and still count as speech, however quiet the room. */
export const MIN_SPEECH_RMS = 0.02;
/** A unit is speech when it is this many times the room's level. */
const FLOOR_MULTIPLIER = 3;
/** While the reply plays, a unit is speech only when it is this many times the echo expected to be left in it. */
const ECHO_MULTIPLIER = 2;
/** A quiet stretch shorter than this inside speech does not break it. */
const GAP_MS = 120;
/** Units kept to judge the room's level: three seconds. */
const HISTORY_UNITS = 75;

export interface BargeInDetector {
  /**
   * One unit of the microphone. `armed` is true while a reply is being played; the room's level is learned either way, but
   * only an armed detector fires. Returns true at the unit that completes {@link BARGE_IN_MS} of speech, and then starts over.
   * `echo`: the RMS of echo expected left in this unit (`MicUnit.echo`; 0 when none is known); while armed, a unit is loud only at
   * twice that or more, so `Infinity` means sound never fires.
   */
  push(samples: Int16Array, armed: boolean, echo?: number): boolean;
  /** Whether the last unit pushed was loud enough to count as sound (the room's level is learned either way). */
  loud(): boolean;
  /** Forget the speech heard so far (a reply ended, or voice mode was muted). The room's level is kept. */
  reset(): void;
}

const levelOf = (samples: Int16Array): number => {
  if (samples.length === 0) return 0;
  let energy = 0;
  for (const sample of samples) energy += (sample / 32768) ** 2;
  const level = Math.sqrt(energy / samples.length);
  return Number.isFinite(level) ? level : 0;
};

/** The speech heard so far, once each unit is judged loud or not: what makes barge-in fire. */
export interface SpeechCount {
  /** One unit, judged. True at the unit that completes the speech; then it starts over. An unarmed unit forgets the count. */
  push(loud: boolean, armed: boolean): boolean;
  reset(): void;
}

/** Counts loud units toward `fireAfterMs`, allowing quiet gaps shorter than {@link GAP_MS}. */
export function createSpeechCount(fireAfterMs: number = BARGE_IN_MS): SpeechCount {
  let speechMs = 0;
  let quietMs = 0;
  return {
    push(loud, armed) {
      if (!armed) {
        speechMs = 0;
        quietMs = 0;
        return false;
      }
      if (loud) {
        speechMs += UNIT_MS;
        quietMs = 0;
      } else {
        quietMs += UNIT_MS;
        if (quietMs >= GAP_MS) speechMs = 0;
      }
      if (speechMs < fireAfterMs) return false;
      speechMs = 0;
      quietMs = 0;
      return true;
    },
    reset() {
      speechMs = 0;
      quietMs = 0;
    },
  };
}

export function createBargeInDetector(fireAfterMs: number = BARGE_IN_MS): BargeInDetector {
  const history: number[] = [];
  let lastLoud = false;
  const count = createSpeechCount(fireAfterMs);
  const floor = (): number => {
    if (history.length === 0) return 0;
    const sorted = [...history].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length * 0.1)] ?? 0;
  };
  return {
    push(samples, armed, echo = 0) {
      const level = levelOf(samples);
      const expected = armed && !(echo <= 0) ? ECHO_MULTIPLIER * echo : 0;
      const loud = level >= Math.max(MIN_SPEECH_RMS, floor() * FLOOR_MULTIPLIER, expected);
      lastLoud = loud;
      history.push(level);
      if (history.length > HISTORY_UNITS) history.shift();
      return count.push(loud, armed);
    },
    loud: () => lastLoud,
    reset: () => count.reset(),
  };
}

/** How much of the phone's own voice the echo check listens to before it decides: two seconds of 40 ms units. */
export const ECHO_CHECK_MS = 2_000;

/** What the echo check found, as COUNTS ONLY (never audio, never words): one try on a phone tells which way it went. */
export interface EchoCheckResult {
  readonly verdict: 'passed' | 'failed';
  /** How many 40 ms units were listened to. */
  readonly units: number;
  /** How many of them were at or above the speech bar. */
  readonly loudUnits: number;
}

export interface PhoneBargeIn {
  /**
   * One unit of what the microphone really hears, while or not the phone's own voice is speaking. True at the unit that
   * completes {@link PHONE_BARGE_IN_MS} of speech over the phone's voice, and only once the echo check has passed.
   */
  push(samples: Int16Array, speaking: boolean): boolean;
  /** `checking` until the first {@link ECHO_CHECK_MS} of the phone's voice has been heard; then the verdict, for the session. */
  verdict(): 'checking' | 'passed' | 'failed';
}

/**
 * TALKING OVER THE PHONE'S OWN VOICE. The browser cannot hand the page its own voice to cancel from the microphone, so what
 * the microphone hears under it may be echo. Nothing here ever sends audio: the caller keeps zeros going upstream until this
 * says fire. FAIL CLOSED: the first {@link ECHO_CHECK_MS} of the phone's voice is listened to with the same detector; if it
 * would have fired (the room's echo is as loud as speech), barge-in stays OFF for the session and the person taps Mute
 * reply voice instead. Until the check has passed nothing fires, so a phone is never cut off by its own voice.
 */
export function createPhoneBargeIn(onResult?: (result: EchoCheckResult) => void): PhoneBargeIn {
  const detector = createBargeInDetector(PHONE_BARGE_IN_MS);
  let verdict: 'checking' | 'passed' | 'failed' = 'checking';
  let units = 0;
  let loudUnits = 0;
  const settle = (next: 'passed' | 'failed'): void => {
    verdict = next;
    onResult?.({ verdict: next, units, loudUnits });
  };
  return {
    verdict: () => verdict,
    push(samples, speaking) {
      if (!speaking || verdict === 'failed') {
        detector.push(samples, false);
        return false;
      }
      if (verdict === 'passed') return detector.push(samples, true);
      units += 1;
      if (levelOf(samples) >= MIN_SPEECH_RMS) loudUnits += 1;
      if (detector.push(samples, true)) settle('failed');
      else if (units * UNIT_MS >= ECHO_CHECK_MS) {
        // The speech counted while checking is the check's, not barge-in's: a run of echo at the 2 s mark must not carry over.
        detector.reset();
        settle('passed');
      }
      return false;
    },
  };
}
