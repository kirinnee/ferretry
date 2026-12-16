import type { Deliverer } from './deliver.ts';
import type { SpeakerGate } from './speaker-gate.ts';

/**
 * "THAT WAS ME" on the machine: the person says a turn the speaker lock dropped was theirs. The gate says whether the machine still
 * holds it and has not sent it; if so its words go to the ferret exactly as a spoken turn's do (under that turn's usual send id,
 * so a repeat is one message), and how it ended goes to the gate, which tells the page in the snapshot's `speaker` key
 * (`claims`) and teaches the voiceprint when it went. It never touches the open turn, `last` or the lock's state.
 */
export function claimTurn(speaker: SpeakerGate, deliverer: Deliverer, turn: number): void {
  const found = speaker.claim(turn);
  if (found.kind !== 'send') return;
  void deliverer
    .claim(found.words, turn, outcome => speaker.claimOutcome(outcome))
    .then(sent => (sent ? undefined : speaker.claimReopen(turn)));
}
