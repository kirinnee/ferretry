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
 *      a turn judged `other` AS IT STANDS. It is HELD, not dropped: the verdict follows the turn (P1-3), and the daemon moves a turn
 *      another voice opened to `me` ONLY where a window scored as the caller overlaps, IN TIME, the audio of a stop word (it holds both
 *      clocks: the engine's word times, or the audio of the decode that first held the word; `stop-spans.ts`). That move, seen while the
 *      turn is still heard, releases the held stop word at once (the reply AUDIO is cut: always safe), and a stop word heard after it
 *      goes. A turn that stays `other` never cuts, and a caller's "yeah" over a TV moves nothing (unless a TV stop word falls inside her ~1.5 s window: audio only). The WORK is the machine's.
 *   5. A turn that was EVER `other` is never the caller's as a whole (a continuous TV keeps one turn open, and "no" or "wait" are stop
 *      words a TV says): the page cuts only on the daemon's tie above, and only the reply AUDIO. Two real words stay dropped, and such
 *      a turn never feeds speech-wins (`everOther`): the WORK stop stays with the machine's judge. The final judge's `me` alone (a
 *      short turn outside the reply can be the 8 s grace at a low bar, or the tail window made after the turn ended) ties nothing.
 * 6. The WORK stop is another rule from the reply AUDIO's (rule: another voice never stops the ferret's work): a stop word with no
 *    verdict yet, or `unsure`, cuts the reply at once (item 4) but is HELD for the work, and only the turn's `me` lets it interrupt
 *    the work (`workReady`, once: the snapshot that brings `me` hands it back in `work`). `other` never releases it, and `unsure`
 *    does not on the page: the machine's judge owns that (a bare stop vouched at the bare-stop score sends stop-and-wait).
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
  /** Stop words that were held back from the work and may now interrupt it (the turn's `me` arrived), once. Absent when none. */
  readonly work?: readonly { readonly turn: number; readonly text: string }[];
}

export interface SpeakerBarge {
  /** The machine's latest snapshot. */
  snapshot(snapshot: Pick<StreamSnapshot, 'state' | 'turn' | 'speaker'>): SpeakerEffect;
  /** A whole revision of a turn's words (already past the echo filter). Remembered while it waits (a stop word under `other` too). */
  words(turn: number, text: string): SpeakerGate;
  /** The turn being heard now is another voice: its sound makes no pause. */
  readonly holdsPause: boolean;
  /** The turn was ever judged another voice's: its words never interrupt the work (only the machine's judge does that). */
  everOther(turn: number): boolean;
  /** Whether this turn's words may interrupt the ferret's WORK now: no lock, or the lock's verdict on the turn is `me`. */
  workReady(turn: number): boolean;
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
  /** Turns whose verdict was ever `other`: a later `me` there is the caller's only where the daemon tied a stop word to her. */
  const others = new Map<number, true>();
  /** The latest text with a stop word that a turn held under `other`: the caller's, if the daemon moves the turn to `me` while it is heard. */
  const stopHeld = new Map<number, string>();
  /** Of the ever-`other` turns, those the daemon moved to `me` while still heard (a window over a stop word), not the final judge. */
  const vouched = new Map<number, true>();
  /** The latest stop word a turn said with no `me` yet: it cut the reply, and may interrupt the work when `me` comes. */
  const workHeld = new Map<number, string>();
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
        stopHeld.clear();
        vouched.clear();
        workHeld.clear();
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
        // Two real words judged another voice's are gone; a stop word stays held for the daemon's tie (see `words`).
        held.delete(turn);
        workHeld.delete(turn);
        return was === 'other' ? NONE : { resume: true, release: [] };
      }
      // A `me` seen while the turn is still heard, on a turn that was ever `other`, is the daemon tying a stop word to the caller (a
      // window of hers over it); the final judge's `me` (the turn is over: for a short turn it can be the 8 s grace at a low bar) ties
      // nothing. The stop word the turn held under `other` is hers then: cut now, whichever revision held it.
      const moved = verdict === 'me' && others.has(turn) && state === 'hearing';
      if (moved) keep(vouched, turn, true);
      const text = (moved ? stopHeld.get(turn) : undefined) ?? held.get(turn);
      // The turn's `me` also frees the stop word it held from the work (never one of a turn ever `other`: the machine's judge owns it).
      // It cannot meet a waiting text: a waiting text is a revision with no stop word, which drops the held stop word.
      const idle = workHeld.get(turn);
      if (verdict === 'me') workHeld.delete(turn);
      const work = verdict === 'me' && !others.has(turn) && idle !== undefined ? [{ turn, text: idle }] : [];
      if (verdict !== 'me' || text === undefined)
        return work.length === 0 ? NONE : { resume: false, release: [], work };
      held.delete(turn);
      stopHeld.delete(turn);
      return { resume: false, release: [{ turn, text }] };
    },
    everOther: turn => others.has(turn),
    workReady: turn => !locked || verdicts.get(turn) === 'me',
    words(turn, text) {
      if (!locked) return 'go';
      const verdict = verdicts.get(turn);
      // A turn that was ever `other` and is now `me` is the caller's only where the daemon tied a stop word to her while it was heard:
      // then a stop word passes (any revision: the tie is the daemon's, by time), and the rest of the turn (a continuous TV keeps one turn
      // open) is dropped, never held. Under `other` a stop word is held for that tie.
      const gate: SpeakerGate =
        verdict === 'me' && others.has(turn)
          ? !stopsSpeech(text) || (vouched.has(turn) && hasStopWord(text))
            ? 'go'
            : 'drop'
          : gateWords(verdict, text);
      if (verdict === 'other' && hasStopWord(text)) keep(stopHeld, turn, text);
      if (gate === 'wait') keep(held, turn, text);
      else held.delete(turn);
      if (gate === 'go' && hasStopWord(text) && verdict !== 'me') keep(workHeld, turn, text);
      else if (gate !== 'drop' && !hasStopWord(text)) workHeld.delete(turn);
      return gate;
    },
  };
}
