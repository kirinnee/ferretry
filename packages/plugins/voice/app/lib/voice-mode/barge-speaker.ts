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
 *      window scores as the caller (`holdsPause` ends, the sound pauses), and a stop word NEW after that window cuts (rule 5). A turn
 *      that stays `other` never does. Cutting the reply AUDIO is always safe; the WORK is the machine's.
 *   5. A turn that was EVER `other` is never the caller's as a whole (a continuous TV keeps one turn open, and "no" or "wait" are
 *      stop words a TV says): after it moves to `me` only a STOP word the page can TIE to the caller passes, and only to cut the reply
 *      AUDIO. A WINDOW (the turn still being heard) makes the move; the words the turn held then are the TV's, so the stop word must be
 *      in the words ADDED by the first revision after that window (counted in words against the revision seen when the window moved
 *      it), never anywhere in the turn; a stop word held under `other` is dropped for good, never released. The final judge's `me`
 *      alone (a short turn outside the reply can be the 8 s grace at a low bar) ties nothing. Two real words stay dropped, and such a
 *      turn never feeds speech-wins (`everOther`): the WORK stop stays with the machine's judge.
 * The turn a verdict belongs to is the snapshot's `turn`, numbered as `barge-confirm`'s `began` is.
 *
 * Pure: a snapshot or a turn's words in, a decision or the effects to carry out out. No clock is needed.
 */
import type { SpeakerSnapshot, SpeakerVerdict, StreamSnapshot } from '../../../contract/index.ts';
import { hasStopWord, stopsSpeech, wordsOf } from '../../../contract/index.ts';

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
  /** The turn was ever judged another voice's: its words never interrupt the work (only the machine's judge does that). */
  everOther(turn: number): boolean;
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
  /** The words each turn's latest revision held (words are counted, so a revision's new words are the ones past it). */
  const seen = new Map<number, number>();
  /**
   * Of those, the turns a WINDOW (the turn still being heard) moved to `me`: `base`, the words held at that moment (the TV's); `spent`,
   * once the first revision past them has been read. Only a stop word in those new words is the caller's.
   */
  const vouched = new Map<number, { readonly base: number; spent: boolean }>();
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
        seen.clear();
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
        // Words judged another voice's are gone, a stop word too: nothing in them is tied to the caller (see `words`).
        held.delete(turn);
        return was === 'other' ? NONE : { resume: true, release: [] };
      }
      // A `me` made while the turn is still heard is a window that scored as the caller; the final judge's `me` (the turn is over: the
      // state is no longer `hearing`, and for a short turn it can be the 8 s grace at a low bar) ties nothing. The words held so far are
      // the TV's: the caller's are the ones that come after.
      if (verdict === 'me' && others.has(turn) && state === 'hearing' && !vouched.has(turn))
        keep(vouched, turn, { base: seen.get(turn) ?? 0, spent: false });
      const text = held.get(turn);
      if (verdict !== 'me' || text === undefined) return NONE;
      held.delete(turn);
      return { resume: false, release: [{ turn, text }] };
    },
    everOther: turn => others.has(turn),
    words(turn, text) {
      if (!locked) return 'go';
      const verdict = verdicts.get(turn);
      const all = wordsOf(text);
      keep(seen, turn, all.length);
      // A turn that was ever `other` and is now `me`: only a stop word the page can tie to the caller passes (the words the FIRST
      // revision after the vouching window added); the rest of the turn (a continuous TV keeps one turn open) is dropped, never held.
      let gate: SpeakerGate;
      if (verdict === 'me' && others.has(turn)) {
        const window = vouched.get(turn);
        let tied = false;
        if (window !== undefined && !window.spent && all.length > window.base) {
          window.spent = true;
          tied = hasStopWord(all.slice(window.base).join(' '));
        }
        gate = !stopsSpeech(text) || tied ? 'go' : 'drop';
      } else gate = gateWords(verdict, text);
      if (gate === 'wait') keep(held, turn, text);
      else held.delete(turn);
      return gate;
    },
  };
}
