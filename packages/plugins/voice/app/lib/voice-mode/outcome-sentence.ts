import type { TurnOutcome } from '../../../contract/index.ts';

/** What the machine says about a turn that ended badly. A good turn needs no sentence: the chat shows the message. */
const OUTCOME_SENTENCE: Readonly<Record<string, string>> = {
  dropped: 'No words that time.',
  failed: 'The machine could not turn that into words. Try again.',
  cancelled: 'The machine did not hear back from this device, so nothing was sent.',
};

/**
 * The sentence for how the last turn ended, or `null` for nothing. A backchannel ("mm-hm") said over the reply is dropped by
 * the machine on purpose (noise plan N1): it was never meant as a message, so nothing is said about it.
 */
export const outcomeSentence = (last: TurnOutcome): string | null =>
  last.code === 'backchannel' ? null : (OUTCOME_SENTENCE[last.outcome] ?? null);
