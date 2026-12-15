/**
 * SPEECH WINS OVER WORK (voice mode, round 8; words only since the noise plan, N1). When the person starts talking while the
 * ferret is WORKING — running tools, thinking, not only while it speaks — the ferret's turn is interrupted, so what they say
 * next is heard as the next turn and not queued behind work they no longer want. It asks the same stop the actions menu's
 * "Interrupt turn" does (`conversation.interrupt-turn`: Claude Code is interrupted, Codex's turn is interrupted).
 *
 * WORDS ONLY, NEVER SOUND. Stopping work is expensive (the ferret redoes what it was stopped in), so a cough, a fan or typing
 * must never do it: it takes the machine's own words for the open turn — the first real word ({@link INTERRUPT_WORDS}), one that is not
 * backchannel, or one stop word (`contract/backchannel.ts`). There is no energy path at all. Under the phone's own voice the
 * machine is sent zeros, so there are no words and nothing fires until talking over it has released the microphone.
 *
 * ONLY WORDS OF A TURN THAT OPENED WHILE THE FERRET WORKED. The words of the turn that just SENT the work still arrive after the
 * ferret began (the machine finishes streaming the final text after the send): they are the person's own message, not an
 * interruption, so only turns from {@link SpeechWinsState.openTurn} at the moment work began are read.
 *
 * ONCE PER WORKING TURN. A stop is asked for once however long the person goes on talking; the next turn of work arms it again.
 */
import { interruptsWork } from '../../../contract/index.ts';

interface SpeechWinsState {
  /** The ferret is working (a live turn in its `working` state) and the microphone is not muted. */
  readonly working: boolean;
  /** The first turn number that would count as opened now: the open turn while one is being heard, else the next one. */
  readonly openTurn: number;
}

export interface SpeechWins {
  /** What is true now. Call it every unit and before each `words`: it is how the start of a working turn is seen. */
  observe(state: SpeechWinsState): void;
  /** The words so far of a turn (a whole revision). True when this is what asked for the stop. */
  words(turn: number, text: string, nearEcho?: boolean): boolean;
}

export function createSpeechWins(interrupt: () => void): SpeechWins {
  let from: number | undefined;
  let asked = false;
  return {
    observe({ working, openTurn }) {
      if (!working) {
        from = undefined;
        asked = false;
      } else if (from === undefined) from = openTurn;
    },
    words(turn, text, nearEcho = false) {
      if (from === undefined || asked || turn < from || !interruptsWork(text, nearEcho)) return false;
      asked = true;
      interrupt();
      return true;
    },
  };
}
