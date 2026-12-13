/**
 * SPEECH ALWAYS WINS (voice mode, round 8). When the person starts talking while the ferret is WORKING — running tools,
 * thinking, not only while it speaks — the ferret's turn is interrupted, so what they say next is heard as the next turn
 * and not queued behind work they no longer want. It is the same local detector as talking over the reply (`barge-in.ts`,
 * the same 300 ms of speech over a moving floor), fed the same microphone units, and it asks the same stop the actions
 * menu's "Interrupt turn" does (`conversation.interrupt-turn`: Claude Code is interrupted, Codex's turn is interrupted).
 *
 * THE SAME ECHO SAFETY. Under the phone's OWN voice the microphone can hear that voice, so nothing fires there until the echo
 * check has passed, and an echo check that FAILED turns this off for the stream: a room whose echo is as loud as speech would
 * otherwise stop the ferret by itself. The machine's voice is echo-cancelled in the browser and is not held to the check.
 *
 * ONCE PER WORKING TURN. A stop is asked for once however long the person goes on talking; the next turn of work arms it
 * again. Nothing here keeps or sends audio: it reads the units and says "now" once.
 */
import { createBargeInDetector } from './barge-in.ts';

export interface SpeechWinsState {
  /** The ferret is working (a live turn in its `working` state) and the microphone is not muted. */
  readonly working: boolean;
  /** The phone's own voice is speaking, so the microphone may hear it. */
  readonly deviceVoice: boolean;
  /** The stream's echo check. */
  readonly echo: 'checking' | 'passed' | 'failed';
}

export interface SpeechWins {
  /** One 40 ms unit of what the microphone hears. True at the unit that asked for the stop. */
  push(samples: Int16Array, state: SpeechWinsState): boolean;
}

export function createSpeechWins(interrupt: () => void): SpeechWins {
  const detector = createBargeInDetector();
  let asked = false;
  return {
    push(samples, { working, deviceVoice, echo }) {
      if (!working) {
        asked = false;
        detector.push(samples, false);
        return false;
      }
      const safe = echo !== 'failed' && (!deviceVoice || echo === 'passed');
      if (!safe || asked) {
        detector.push(samples, false);
        return false;
      }
      if (!detector.push(samples, true)) return false;
      asked = true;
      interrupt();
      return true;
    },
  };
}
