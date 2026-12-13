/**
 * PAUSE ON SOUND, STOP ON WORDS, RESUME ON NOTHING (voice noise plan, N1). The barge-in detector (`barge-in.ts`) only hears
 * LOUDNESS, so a cough, typing, a fan or an "mm-hm" fires it just as speech does. What it fires is therefore only a PAUSE:
 *
 *   idle ──sound──▶ paused ──words──▶ stopped (the reply is hushed and cut, as it always was)
 *                      └──nothing for {@link RESUME_AFTER_MS} after the sound ended──▶ resumed (nothing was said to the machine)
 *
 * The person still hears the reply go quiet at the same 300 ms, so it still feels instant; but the machine is told NOTHING
 * until words prove it was speech, so a false alarm drops no line and the ferret is never told it was cut.
 *
 * The WORDS are the machine's own for the open turn (`words(turn, text)`): at least two that are not backchannel, or one stop
 * word (`contract/backchannel.ts`). Only turns that opened at or after the pause count: the final words of the person's
 * PREVIOUS turn arrive late and are not an interruption. A pause that never gets words ends by itself after
 * {@link MAX_PAUSE_MS} (a fan that never stops must not hold the reply for ever), and when the reply stops being played.
 *
 * Pure: time is the `now` of the units it is fed, and every decision is a returned action the caller carries out.
 */
import { stopsSpeech } from '../../../contract/index.ts';

/** How long after the LAST loud unit a pause waits for words before it gives the reply back. */
export const RESUME_AFTER_MS = 1_500;
/** The longest a pause lasts, however long the noise goes on. */
export const MAX_PAUSE_MS = 6_000;

export type BargeAction = 'pause' | 'resume' | 'stop';

interface BargeUnit {
  readonly now: number;
  /** A reply of the machine's voice is being played. */
  readonly armed: boolean;
  /** The detector completed its 300 ms of sound on this unit. */
  readonly fired: boolean;
  /** This unit was loud enough to count as sound. */
  readonly loud: boolean;
  /** The first turn number that would count as opened now (see `speech-wins.ts`). */
  readonly openTurn: number;
}

export interface BargeConfirm {
  /** One 40 ms unit of the microphone. */
  unit(unit: BargeUnit): BargeAction | undefined;
  /** A whole revision of a turn's words. `stop` when they prove the person is talking over the reply. */
  words(turn: number, text: string): BargeAction | undefined;
  /** The stream ends or the microphone goes away: a pause is given back. */
  release(): BargeAction | undefined;
  readonly paused: boolean;
}

interface Paused {
  readonly at: number;
  lastLoud: number;
  readonly fromTurn: number;
}

export function createBargeConfirm(): BargeConfirm {
  let paused: Paused | undefined;
  const give = (): BargeAction => {
    paused = undefined;
    return 'resume';
  };
  return {
    get paused() {
      return paused !== undefined;
    },
    unit({ now, armed, fired, loud, openTurn }) {
      if (paused === undefined) {
        if (!armed || !fired) return undefined;
        paused = { at: now, lastLoud: now, fromTurn: openTurn };
        return 'pause';
      }
      // The reply ended under the pause: nothing is left to resume, but the output must be given back.
      if (!armed) return give();
      if (loud) paused.lastLoud = now;
      if (now - paused.lastLoud >= RESUME_AFTER_MS || now - paused.at >= MAX_PAUSE_MS) return give();
      return undefined;
    },
    words(turn, text) {
      if (paused === undefined || turn < paused.fromTurn || !stopsSpeech(text)) return undefined;
      paused = undefined;
      return 'stop';
    },
    release: () => (paused === undefined ? undefined : give()),
  };
}
