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
 * word (`contract/backchannel.ts`). They stop a playing reply WITH OR WITHOUT a pause first: soft or short speech can be
 * recognized without ever reaching the 300 ms of sound. Only turns that OPENED AFTER THE REPLY WAS FIRST HEARD count: a turn
 * already open (or already sent) when its first sound played was said before it, and its words, however late they arrive, are not
 * an interruption. "Heard" is actual playback (`sounding`: sound is in the player), not the reader being active, which starts
 * while the machine is still making the first sound; a pause also waits for it. A pause that never gets words ends by itself after
 * {@link MAX_PAUSE_MS} (a fan that never stops must not hold the reply for ever), and when the reply stops being played.
 *
 * Pure: time is the `now` of the units it is fed, and every decision is a returned action the caller carries out.
 */
import { stopsSpeech } from '../../../contract/index.ts';

/** How long after the LAST loud unit a pause waits for words before it gives the reply back. */
export const RESUME_AFTER_MS = 1_500;
/** The longest a pause lasts, however long the noise goes on. */
export const MAX_PAUSE_MS = 6_000;
/**
 * A turn the machine first tells of this soon after the reply's first sound was heard BEGAN BEFORE IT. The machine opens a turn
 * only once it has 256 ms of speech (its shortest speech span, `daemon/lib/engine/spans.ts`), and the speech's trip up and the
 * news's trip down only add to that, so a turn told of sooner than this after the first sound started before anything was heard:
 * its words are not an interruption. (A turn told of later may have started either side; it counts, as real overlap must.)
 */
export const OPENED_BEFORE_MS = 256;

export type BargeAction = 'pause' | 'resume' | 'stop';

interface BargeUnit {
  readonly now: number;
  /** A reply of the machine's voice is being played (its reader is active, from before its first sound to after its last). */
  readonly armed: boolean;
  /** Its sound is actually in the player now (scheduled or held by a pause), not merely being made. */
  readonly sounding: boolean;
  /** The detector completed its 300 ms of sound on this unit. */
  readonly fired: boolean;
  /** This unit was loud enough to count as sound. */
  readonly loud: boolean;
  /** The number the NEXT turn to open will have: the newest turn the machine has told of, plus one. */
  readonly newTurn: number;
}

export interface BargeConfirm {
  /** One 40 ms unit of the microphone. */
  unit(unit: BargeUnit): BargeAction | undefined;
  /** The machine told of a newer turn between units: `newTurn` as in a unit. */
  told(newTurn: number): void;
  /** A whole revision of a turn's words. `stop` when they prove the person is talking over the reply. */
  words(turn: number, text: string): BargeAction | undefined;
  /** The stream ends or the microphone goes away: a pause is given back. */
  release(): BargeAction | undefined;
  readonly paused: boolean;
}

/** A reply heard since this turn number would open: words of earlier turns are not an interruption of it. */
interface Playing {
  fromTurn: number;
  /** When its first sound was heard. */
  readonly at: number;
}

interface Paused {
  readonly at: number;
  lastLoud: number;
}

export function createBargeConfirm(): BargeConfirm {
  let paused: Paused | undefined;
  let playing: Playing | undefined;
  /** This reply has been stopped already: later words of the same turn must not stop it again. */
  let stopped = false;
  let last = 0;
  /** A turn told of within {@link OPENED_BEFORE_MS} of the first sound opened before it: it moves the start past that turn. */
  const see = (newTurn: number): void => {
    if (playing !== undefined && last - playing.at < OPENED_BEFORE_MS)
      playing.fromTurn = Math.max(playing.fromTurn, newTurn);
  };
  const give = (): BargeAction => {
    paused = undefined;
    return 'resume';
  };
  return {
    get paused() {
      return paused !== undefined;
    },
    unit({ now, armed, sounding, fired, loud, newTurn }) {
      last = now;
      if (!armed) {
        playing = undefined;
        stopped = false;
      } else if (playing !== undefined) see(newTurn);
      // The first sound of the reply is heard: from here on, a turn that opens was said over it. A gap between its lines later
      // does not move this (the reply is still being read).
      else if (sounding) playing = { fromTurn: newTurn, at: now };
      if (paused === undefined) {
        if (playing === undefined || !fired) return undefined;
        paused = { at: now, lastLoud: now };
        return 'pause';
      }
      // The reply ended under the pause: nothing is left to resume, but the output must be given back.
      if (!armed) return give();
      if (loud) paused.lastLoud = now;
      if (now - paused.lastLoud >= RESUME_AFTER_MS || now - paused.at >= MAX_PAUSE_MS) return give();
      return undefined;
    },
    words(turn, text) {
      // WORDS STOP A REPLY ON THEIR OWN: the energy rule is only the immediate pause, and soft or short speech can be
      // recognized without ever reaching it. So a reply that is playing (paused or not) is stopped by the words alone.
      const from = playing?.fromTurn;
      if (stopped || from === undefined || turn < from || !stopsSpeech(text)) return undefined;
      paused = undefined;
      stopped = true;
      return 'stop';
    },
    told: see,
    release: () => (paused === undefined ? undefined : give()),
  };
}
