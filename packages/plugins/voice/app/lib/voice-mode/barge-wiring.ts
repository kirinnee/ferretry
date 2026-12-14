/**
 * THE PAGE'S HALF OF TALKING OVER THE FERRET, in one place (voice noise plan, N1). It owns the sound detector, the
 * pause-confirm-resume machine (`barge-confirm.ts`) and speech-wins (`speech-wins.ts`), feeds them what the stream says, and hands
 * every decision to the panel as one of four effects. Nothing here touches the page or the machine: the panel carries them out.
 *
 *   - `pause`   the reply goes quiet in place (the sound's own clock stops); nothing is said to the machine.
 *   - `resume`  it carries on from the same word: it was noise, and nothing was dropped.
 *   - `stop`    words proved it: today's cut (hush, the cut note, the rest of the turn dropped).
 *   - `interruptWork`  three real words, or a stop word, while the ferret works (the spoken reply is stopped with it).
 *
 * Words that are only the reply's own coming back through the microphone (`isEchoOf`) decide nothing: they neither stop the reply
 * nor interrupt the ferret's work, and the machine does not send them. A pause they started is given back by the confirm
 * machine's own timer, so an echo costs a moment of the reply, never the reply.
 *
 * TIME is counted in the 40 ms microphone units it is fed (they arrive in real time), so a paused or muted microphone never
 * makes a pause run out by itself; the panel releases a pause when the microphone goes away.
 */
import type { StreamSnapshot } from '../../../contract/index.ts';
import { ECHO_TAIL_MS, ECHO_WORDS_KEPT, UNIT_MS, isEchoOf, wordsOf } from '../../../contract/index.ts';
import { createBargeInDetector } from './barge-in.ts';
import { type BargeAction, createBargeConfirm } from './barge-confirm.ts';
import { createSpeechWins } from './speech-wins.ts';

export interface BargeEffects {
  readonly pause: () => void;
  readonly resume: () => void;
  readonly stop: () => void;
  readonly interruptWork: () => void;
}

export interface BargeWiring {
  /**
   * One unit of the microphone as the machine hears it: EVERY unit the stream sends, in order, from its first, so the count here is
   * the machine's (a snapshot's `began` is a unit number on it). `armed`: the machine's voice is reading (from before its first sound).
   * `working`: the ferret is. `sounding`: the reply's sound is actually in the player (left out, the same as `armed`).
   */
  unit(samples: Int16Array, armed: boolean, working: boolean, sounding?: boolean): void;
  /**
   * The machine's latest snapshot: which turn is open (speech-wins), and in which microphone unit its speech began (whose
   * words count as talking over the reply, `barge-confirm.ts`).
   */
  snapshot(snapshot: Pick<StreamSnapshot, 'state' | 'turn' | 'began'>): void;
  /** The text of a piece of the reply that is being played: its words are what an echo is compared with. */
  spoken(text: string): void;
  /** A whole revision of the open turn's words. */
  words(words: { readonly turn: number; readonly text: string }): void;
  /** Gives a pause back (the stream or the microphone went away). */
  release(): void;
}

export function createBargeWiring(effects: BargeEffects): BargeWiring {
  const detector = createBargeInDetector();
  const confirm = createBargeConfirm();
  const wins = createSpeechWins(() => {
    effects.interruptWork();
    // The turn is being stopped: whatever it still had to say is dropped with it.
    effects.stop();
  });
  /** How many microphone units have been fed: the next one's number on the count the machine's `began` is in. */
  let units = 0;
  let openTurn = 0;
  let working = false;
  /** The reply's words heard recently, oldest first, and how many units have passed since the machine's voice last read. */
  let recent: string[] = [];
  let quiet = 0;
  const act = (action: BargeAction | undefined): void => {
    if (action !== undefined) effects[action]();
  };
  return {
    unit(samples, armed, isWorking, sounding = armed) {
      const unit = units;
      units += 1;
      const now = units * UNIT_MS;
      working = isWorking;
      quiet = armed ? 0 : quiet + 1;
      if (quiet * UNIT_MS > ECHO_TAIL_MS) recent = [];
      wins.observe({ working, openTurn });
      const fired = detector.push(samples, armed);
      act(confirm.unit({ now, unit, armed, sounding, fired, loud: detector.loud() }));
    },
    snapshot({ state, turn, began }) {
      openTurn = state === 'hearing' ? turn : turn + 1;
      if (began !== undefined) confirm.began(turn, began);
    },
    spoken(text) {
      quiet = 0;
      recent = [...recent, ...wordsOf(text)].slice(-ECHO_WORDS_KEPT);
    },
    words({ turn, text }) {
      wins.observe({ working, openTurn });
      if (isEchoOf(text, recent)) return;
      act(confirm.words(turn, text));
      wins.words(turn, text);
    },
    release: () => act(confirm.release()),
  };
}
