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
 * recognized without ever reaching the 300 ms of sound.
 *
 * WHOSE WORDS COUNT is decided on THE AUDIO TIMELINE, never by when news of a turn arrives (review 3358 fix2, 1). Both ends count
 * the same thing: the microphone's 40 ms units, from the stream's first. The page notes the unit it was capturing when the reply's
 * first sound was in its player (`sounding`: actual playback, not the reader being active, which starts while the machine is still
 * making the first sound); the machine says in which unit each turn's speech BEGAN (`began`, from its own speech spans). Only a turn whose speech
 * began in that unit or later was said over the reply. One that began before it was said before anything was heard, and its
 * words, however late they or the news of the turn arrive, are not an interruption (the machine's spans start 30 ms early, which
 * only leans a close call towards "before").
 * A turn the machine has not placed is not known to be over the reply, so it never cuts it (a pause still gives it back).
 *
 * A pause also waits for the first sound. A pause that never gets words ends by itself after {@link MAX_PAUSE_MS} (a fan that never
 * stops must not hold the reply for ever), and when the reply stops being played.
 *
 * WHEN THE PERSON SPEAKS, THE OLD ANSWER NEVER COMES BACK (owner 2026-12-24: "the moment our voice runs, it SHOULD interrupt and
 * prevent the previous message from being said"). On a slow computer the words come later than {@link RESUME_AFTER_MS}, so a pause
 * that resumed on silence let the old answer go on while the person talked. So while the machine has a turn OPEN (heard, or being
 * finished: the snapshot's in-flight turn) whose speech began over the reply (its onset is placed and is at or after the reply's first
 * sound), the pause HOLDS, past {@link RESUME_AFTER_MS} and past {@link MAX_PAUSE_MS}. It ends in one of two ways:
 *   - the turn is SENT, or has real words: the reply is stopped for good (an outcome of `sent` always does, also a one-word turn);
 *   - the machine dropped the turn (noise, backchannel, no words, another voice, a failure): the pause is given back at once.
 * No turn opened at all (a cough): it resumes {@link RESUME_AFTER_MS} after the sound, as before. A lost stream or a mute gives the
 * pause back through `release`, as before. THE LAST LIMIT: a turn that never ends (a TV in the room keeps one open for as long as it
 * talks; the machine itself cuts a turn at 120 s) holds the pause for at most {@link HOLD_MAX_MS}; after that the reply is given back
 * and that turn does not pause it again.
 *
 * Pure: time is the `now` of the units it is fed, and every decision is a returned action the caller carries out.
 */
import { stopsSpeech } from '../../../contract/index.ts';

/** How long after the LAST loud unit a pause waits for words before it gives the reply back. */
export const RESUME_AFTER_MS = 1_500;
/** The longest a pause lasts, however long the noise goes on, when no turn of the machine's is open over the reply. */
export const MAX_PAUSE_MS = 6_000;
/**
 * The last limit of a pause that waits for a turn opened over the reply (a TV or a long noise that keeps the turn open): the reply is given back
 * then, and the turn pauses it no more. A slow machine finishes a turn in a few seconds; this is far past that and far short of the 120 s
 * the machine allows one turn.
 */
export const HOLD_MAX_MS = 20_000;
/** How many turns' onsets are remembered: words only ever arrive for the newest one or two. */
const TURNS_KEPT = 8;

/**
 * `retire`: a turn the machine SENT (its message has already gone) ends the old answer for good. It is a plain hush, never a cut: the ferret
 * is not told (a cut note would be a second message of its own, a second turn for one "Yes.", and its row would cut the new answer again).
 * `stop`: the person's words stopped the reply, and the cut note rides on that very message.
 */
export type BargeAction = 'pause' | 'resume' | 'stop' | 'retire';

/**
 * Why a turn's words did not stop the reply: no reply was playing, it was already stopped, the machine has not placed the turn,
 * the turn began before the reply's first sound, or the words are too few (one real word that is not a stop word).
 */
type BargeDecline = 'no_reply' | 'already_stopped' | 'not_placed' | 'before_reply' | 'too_few_words';

interface BargeUnit {
  readonly now: number;
  /** Which microphone unit this is, from the stream's first (0): the count the machine's `began` is in. */
  readonly unit: number;
  /** A reply of the machine's voice is being played (its reader is active, from before its first sound to after its last). */
  readonly armed: boolean;
  /** Its sound is actually in the player now (scheduled or held by a pause), not merely being made. */
  readonly sounding: boolean;
  /** The detector completed its 300 ms of sound on this unit. */
  readonly fired: boolean;
  /** This unit was loud enough to count as sound. */
  readonly loud: boolean;
}

export interface BargeConfirm {
  /** One 40 ms unit of the microphone. */
  unit(unit: BargeUnit): BargeAction | undefined;
  /** The machine placed where a turn's speech began: in microphone unit `unit` (the count `BargeUnit.unit` is in). */
  began(turn: number, unit: number): void;
  /** A whole revision of a turn's words. `stop` when they prove the person is talking over the reply. */
  words(turn: number, text: string): BargeAction | undefined;
  /** Why {@link words} would not stop the reply on these words now, or `undefined` when it would. */
  declined(turn: number, text: string): BargeDecline | undefined;
  /**
   * The machine's word on its turns, with every snapshot: `open` is the turn in flight (heard or being finished), `last` how the newest
   * turn ended. `sent` ends a playing reply for good (`retire`: a plain hush, no cut note, no message); any other end gives a pause back (`resume`). Each `last` is read once.
   */
  turn(state: {
    readonly open: number | undefined;
    readonly last?: { readonly turn: number; readonly outcome: string } | undefined;
  }): { readonly action: BargeAction; readonly turn: number } | undefined;
  /** A `retire` that found nothing to end (the answer in hand is the new one's): the reply is not marked stopped, so the person can talk over it. */
  rearm(): void;
  /** The stream ends or the microphone goes away: a pause is given back. */
  release(): BargeAction | undefined;
  readonly paused: boolean;
}

interface Paused {
  readonly at: number;
  lastLoud: number;
}

export function createBargeConfirm(): BargeConfirm {
  let paused: Paused | undefined;
  /** The microphone unit in which the reply's first sound was in the player; `undefined` while none is playing. */
  let heardAt: number | undefined;
  /** This reply has been stopped already: later words of the same turn must not stop it again. */
  let stopped = false;
  /** Where each recent turn's speech began, in microphone units. */
  const onsets = new Map<number, number>();
  /** The turn the machine has open now (heard or being finished), if any. */
  let open: number | undefined;
  /** The newest turn outcome already acted on (the first snapshot's is the stream's own backlog, never acted on). */
  let handled: number | undefined;
  /** The turn whose hold ran to its last limit: it pauses nothing more. */
  let limited: number | undefined;
  /** The open turn began over the reply (placed, at or after its first sound): a pause waits for it. */
  const holdsFor = (): boolean => {
    const onset = open === undefined ? undefined : onsets.get(open);
    return onset !== undefined && heardAt !== undefined && onset >= heardAt;
  };
  const declined = (turn: number, text: string): BargeDecline | undefined => {
    const onset = onsets.get(turn);
    if (heardAt === undefined) return 'no_reply';
    if (stopped) return 'already_stopped';
    if (onset === undefined) return 'not_placed';
    if (onset < heardAt) return 'before_reply';
    return stopsSpeech(text) ? undefined : 'too_few_words';
  };
  const give = (): BargeAction => {
    paused = undefined;
    return 'resume';
  };
  return {
    get paused() {
      return paused !== undefined;
    },
    unit({ now, unit, armed, sounding, fired, loud }) {
      if (!armed) {
        heardAt = undefined;
        stopped = false;
      }
      // The first sound of the reply is in the player: from here on, speech that begins was said over it. A gap between its lines
      // later does not move this (the reply is still being read).
      else if (heardAt === undefined && sounding) heardAt = unit;
      if (paused === undefined) {
        // A reply already stopped is not paused again: the page learns the reader stopped a few units after the stop, and the
        // person's sound keeps firing the detector meanwhile (it fires every 300 ms of sound).
        if (heardAt === undefined || stopped || !fired) return undefined;
        if (limited !== undefined && limited === open) return undefined;
        paused = { at: now, lastLoud: now };
        return 'pause';
      }
      // The reply ended under the pause: nothing is left to resume, but the output must be given back.
      if (!armed) return give();
      if (loud) paused.lastLoud = now;
      if (holdsFor()) {
        // A turn is open over the reply: only its end (words, sent, dropped) decides, up to the last limit.
        if (now - paused.at < HOLD_MAX_MS) return undefined;
        limited = open;
        return give();
      }
      if (now - paused.lastLoud >= RESUME_AFTER_MS || now - paused.at >= MAX_PAUSE_MS) return give();
      return undefined;
    },
    began(turn, unit) {
      onsets.delete(turn);
      onsets.set(turn, unit);
      // Past the limit the map holds TURNS_KEPT + 1 turns, so its oldest (the first key, in insertion order) is always there.
      if (onsets.size > TURNS_KEPT) onsets.delete(onsets.keys().next().value as number);
    },
    words(turn, text) {
      // WORDS STOP A REPLY ON THEIR OWN: the energy rule is only the immediate pause, and soft or short speech can be
      // recognized without ever reaching it. So a reply that is playing (paused or not) is stopped by the words alone, when the
      // speech they are of began over it.
      if (declined(turn, text) !== undefined) return undefined;
      paused = undefined;
      stopped = true;
      return 'stop';
    },
    declined,
    turn(state) {
      open = state.open;
      const last = state.last;
      if (handled === undefined) {
        handled = last?.turn ?? -1;
        return undefined;
      }
      if (last === undefined || last.turn <= handled) return undefined;
      handled = last.turn;
      if (last.outcome === 'sent') {
        // A turn that was SENT is a newer message: the old answer that is playing (or paused) never comes back.
        // Sound heard or not: the lines still waiting are hushed too (an answer the slow machine has not made a sound of yet must not start
        // after the person spoke). Whether it is the OLD answer is the page's to say (`BargeEffects.retire`).
        if (stopped) return undefined;
        paused = undefined;
        stopped = true;
        return { action: 'retire', turn: last.turn };
      }
      // The machine dropped it (noise, backchannel, no words, another voice) or it failed: nothing was said, the reply goes on.
      return paused === undefined ? undefined : { action: give(), turn: last.turn };
    },
    rearm: () => {
      stopped = false;
    },
    release: () => (paused === undefined ? undefined : give()),
  };
}
