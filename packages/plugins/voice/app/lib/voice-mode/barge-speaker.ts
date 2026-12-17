/**
 * SPEAKER LOCK, WHOSE WORDS MAY STOP THE REPLY (owner order 2026-12-15: another voice, a second person or a video in the room, is
 * never sent as the person's turn and MUST NOT STOP the reply; the person's own "stop" still works). The page half of the lock's
 * barge-in, beside `barge-confirm.ts` (which it never edits: it only decides what reaches it).
 *
 * ONLY WHILE THE LOCK IS `locked`. In `learning`, `off`, `unavailable`, or with no `speaker` key in the snapshot, every call
 * answers "go" / nothing: the page behaves exactly as it did before the lock.
 *
 * While locked, the machine's verdict on a turn (`me` / `other` / `unsure`; early from the turn's first second or so, final at its
 * end; `speaker.ts`) decides:
 *   1. sound still pauses the reply at 300 ms (unchanged), unless the open turn is already `other`: then there is no pause at all;
 *   2. a turn judged `other` never stops the reply, and a reply paused for it is given back AT ONCE;
 *   3. two real words (the non-stop-word rule) stop only on `me`; with no verdict yet, or `unsure`, they WAIT (the reply stays
 *      paused; the pause's own bound still ends it) and are released when `me` arrives;
 *   4. a stop word stops on `me`, on `unsure` and on no verdict yet (a bare "stop" is too short to judge: owner pick), and never on
 *      a turn judged `other` AS IT STANDS: the verdict follows the turn (P1-3), so a turn another voice opened moves to `me` once a
 *      window scores as the caller, and the stop word held under `other` is re-gated then: the sound's pause comes (`holdsPause` ends)
 *      and the held word cuts. A turn that stays `other` never does. Cutting the reply AUDIO is always safe; the WORK is the machine's.
 *   5. A turn that was EVER `other` is never the caller's as a whole (a continuous TV keeps one turn open): after it moves to `me` only a
 *      STOP word passes, and only when a WINDOW made the move (the turn still being heard). The final judge's `me` alone (a short turn
 *      outside the reply can be the 8 s grace at a low bar) releases nothing, and two real words stay dropped: they cut nothing and
 *      never interrupt the work.
 * The turn a verdict belongs to is the snapshot's `turn`, numbered as `barge-confirm`'s `began` is.
 *
 * Pure: a snapshot or a turn's words in, a decision or the effects to carry out out. No clock is needed.
 */
import type { SpeakerSnapshot, SpeakerVerdict, StreamSnapshot } from '../../../contract/index.ts';
import { hasStopWord, stopsSpeech } from '../../../contract/index.ts';

/** `go`: carry on as today. `wait`: not yet (hold the text). `drop`: this voice may not stop the reply. */
export type SpeakerGate = 'go' | 'wait' | 'drop';

/** What a snapshot asks for. */
interface SpeakerEffect {
  /** Give a paused reply back now (the open turn was judged another voice). */
  readonly resume: boolean;
  /** Words that were waiting for this verdict and may now count, as if just heard. */
  readonly release: readonly { readonly turn: number; readonly text: string }[];
}

export interface SpeakerBarge {
  /** The machine's latest snapshot. */
  snapshot(snapshot: Pick<StreamSnapshot, 'state' | 'turn' | 'speaker'>): SpeakerEffect;
  /** A whole revision of a turn's words (already past the echo filter). Remembered while it waits (a stop word dropped on `other` too). */
  words(turn: number, text: string): SpeakerGate;
  /** The turn being heard now is another voice: its sound makes no pause. */
  readonly holdsPause: boolean;
}

/** How many turns' verdicts and waiting words are remembered. */
const TURNS_KEPT = 8;

const NONE: SpeakerEffect = { resume: false, release: [] };

/** The decision for one turn's words given its verdict (`undefined`: not known yet). */
export function gateWords(verdict: SpeakerVerdict | undefined, text: string): SpeakerGate {
  if (!stopsSpeech(text)) return 'go';
  if (hasStopWord(text)) return verdict === 'other' ? 'drop' : 'go';
  if (verdict === 'me') return 'go';
  return verdict === 'other' ? 'drop' : 'wait';
}

export function createSpeakerBarge(): SpeakerBarge {
  let locked = false;
  let hearing: number | undefined;
  const verdicts = new Map<number, SpeakerVerdict>();
  const held = new Map<number, string>();
  /** Turns whose verdict was ever `other`: a later `me` there is the caller's WINDOW, never proof the turn's other words are theirs. */
  const others = new Map<number, true>();
  /** Of those, the turns a WINDOW (the turn still being heard) moved to `me`: the only `me` that releases a held stop word. */
  const vouched = new Map<number, true>();
  const keep = <T>(map: Map<number, T>, turn: number, value: T): void => {
    map.delete(turn);
    map.set(turn, value);
    if (map.size > TURNS_KEPT) map.delete(map.keys().next().value as number);
  };
  return {
    get holdsPause() {
      return locked && hearing !== undefined && verdicts.get(hearing) === 'other';
    },
    snapshot({ state, turn, speaker }: { state: StreamSnapshot['state']; turn: number; speaker?: SpeakerSnapshot }) {
      locked = speaker?.lock === 'locked';
      if (!locked) {
        verdicts.clear();
        held.clear();
        others.clear();
        vouched.clear();
        hearing = undefined;
        return NONE;
      }
      hearing = state === 'hearing' ? turn : undefined;
      const verdict = speaker?.verdict;
      if (verdict === undefined) return NONE;
      // EDGE, not level: the machine keeps a turn's verdict until the next turn opens and re-sends it every tick, so only the
      // tick on which the verdict BECOMES `other` gives a paused reply back. Later ticks must not undo a pause the person's
      // own sound makes over the reply after that turn ended.
      const was = verdicts.get(turn);
      keep(verdicts, turn, verdict);
      if (verdict === 'other') {
        keep(others, turn, true);
        // Two real words judged another voice's are gone; a STOP word waits for the turn to move to `me` (a window that scored as the caller).
        const text = held.get(turn);
        if (text !== undefined && !hasStopWord(text)) held.delete(turn);
        return was === 'other' ? NONE : { resume: true, release: [] };
      }
      // A `me` made while the turn is still heard is a window that scored as the caller; the final judge's `me` (the turn is over: the
      // state is no longer `hearing`, and for a short turn it can be the 8 s grace at a low bar) is not enough on its own to let a held
      // stop word through.
      if (verdict === 'me' && others.has(turn) && state === 'hearing') keep(vouched, turn, true);
      const text = held.get(turn);
      if (verdict !== 'me' || text === undefined) return NONE;
      if (hasStopWord(text) && others.has(turn) && !vouched.has(turn)) return NONE;
      held.delete(turn);
      return { resume: false, release: [{ turn, text }] };
    },
    words(turn, text) {
      if (!locked) return 'go';
      const verdict = verdicts.get(turn);
      // A turn that was ever `other` and is now `me`: only the caller's stop word, and only a window's `me`, passes; its other
      // words (a continuous TV keeps one turn open) are dropped as before, never held.
      const gate =
        verdict === 'me' && others.has(turn)
          ? !stopsSpeech(text)
            ? 'go'
            : hasStopWord(text) && vouched.has(turn)
              ? 'go'
              : 'drop'
          : gateWords(verdict, text);
      if (gate === 'wait' || (gate === 'drop' && hasStopWord(text))) keep(held, turn, text);
      else held.delete(turn);
      return gate;
    },
  };
}
