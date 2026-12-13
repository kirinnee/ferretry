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
 * TIME is counted in the 40 ms microphone units it is fed (they arrive in real time), so a paused or muted microphone never
 * makes a pause run out by itself; the panel releases a pause when the microphone goes away.
 */
import type { StreamSnapshot } from '../../../contract/index.ts';
import { UNIT_MS } from '../../../contract/index.ts';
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
   * One unit of the microphone as the machine hears it. `armed`: the machine's voice is reading (from before its first sound).
   * `working`: the ferret is. `sounding`: the reply's sound is actually in the player (left out, the same as `armed`).
   */
  unit(samples: Int16Array, armed: boolean, working: boolean, sounding?: boolean): void;
  /** The machine's latest snapshot: which turn is open decides whose words count. */
  snapshot(snapshot: Pick<StreamSnapshot, 'state' | 'turn'>): void;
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
  let now = 0;
  let openTurn = 0;
  /** The number the next turn to open will have (the newest the machine told of, plus one). */
  let newTurn = 1;
  let working = false;
  const act = (action: BargeAction | undefined): void => {
    if (action !== undefined) effects[action]();
  };
  return {
    unit(samples, armed, isWorking, sounding = armed) {
      now += UNIT_MS;
      working = isWorking;
      wins.observe({ working, openTurn });
      const fired = detector.push(samples, armed);
      act(confirm.unit({ now, armed, sounding, fired, loud: detector.loud(), newTurn }));
    },
    snapshot({ state, turn }) {
      openTurn = state === 'hearing' ? turn : turn + 1;
      newTurn = turn + 1;
      confirm.told(newTurn);
    },
    words({ turn, text }) {
      wins.observe({ working, openTurn });
      act(confirm.words(turn, text));
      wins.words(turn, text);
    },
    release: () => act(confirm.release()),
  };
}
