import {
  decodeClaimFrame,
  decodeInterruptedFrame,
  decodeLevelFrame,
  type TurnOutcome,
} from '../../../contract/index.ts';
import type { Deliverer } from './deliver.ts';
import type { SpeakerGate } from './speaker-gate.ts';

/**
 * "THAT WAS ME" on the machine: the person says a turn the speaker lock dropped was theirs. The gate says whether the machine still
 * holds it and has not sent it; if so its words go to the ferret exactly as a spoken turn's do (under that turn's usual send id,
 * so a repeat is one message), and how it ended goes to the gate, which tells the page in the snapshot's `speaker` key
 * (`claims`) and teaches the voiceprint when it went. It never touches the open turn, `last` or the lock's state.
 */
function claimTurn(speaker: SpeakerGate, deliverer: Deliverer, turn: number): void {
  const found = speaker.claim(turn);
  if (found.kind !== 'send') return;
  const settled = (outcome: TurnOutcome): void => {
    if (outcome.outcome === 'sent' || outcome.outcome === 'failed')
      speaker.claimOutcome({ ...outcome, outcome: outcome.outcome });
  };
  void deliverer.claim(found.words, turn, settled).then(sent => (sent ? undefined : speaker.claimReopen(turn)));
}

/**
 * A text frame of the open stream: whether it is a claim or "the page interrupted the work" (and was taken as one). A well-formed
 * interrupted report is only believed for the voice turn `current` or the one just before it (a frame can trail the next turn's
 * opening by a round trip): a stale or future turn is taken and ignored, so a stray frame cannot make another turn's stop a plain send.
 */
export function onClaimFrame(text: string, speaker: SpeakerGate, deliverer: Deliverer, current: number): boolean {
  const claim = decodeClaimFrame(text);
  if (claim !== undefined) {
    claimTurn(speaker, deliverer, claim.turn);
    return true;
  }
  const level = decodeLevelFrame(text);
  if (level !== undefined) {
    speaker.setLevel(level.level);
    return true;
  }
  const interrupted = decodeInterruptedFrame(text);
  if (interrupted === undefined) return false;
  if (interrupted.turn === current || interrupted.turn === current - 1)
    deliverer.sendNow.interrupts.pageInterrupted(interrupted.turn);
  return true;
}
