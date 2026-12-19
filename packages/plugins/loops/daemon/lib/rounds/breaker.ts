/**
 * WHAT A BREAKER TRIP DOES (E11; pure). The rule that decides a trip is Part C's `evaluateBreaker`; this file only turns its answer
 * into what the runner owes the Board and the owner:
 *
 *  - the task's stage: `failed` when the deadline is among the reasons (the work model: a task whose deadline passed FAILS and says
 *    why), `stalled` otherwise;
 *  - one sentence that keeps EVERY reason, each once and in the rule's own order, deadline first when it is there: a trip for the
 *    round cap and the deadline together must still name the deadline (C r2-gpt, C r2 #7);
 *  - the ONE Inbox item that offers the owner the four choices, under a key that names the task, the run and the round, so a retry or
 *    a restart raises it once.
 */
import { BREAKER_MESSAGES, type BreakerReason, type BreakerTrip, type OwnerChoice } from '../../../contract/index.ts';

type TripStage = 'stalled' | 'failed';

export interface TripOutcome {
  readonly stage: TripStage;
  /** Every reason once, the deadline first when it is one. */
  readonly reasons: readonly BreakerReason[];
  /** What the task's history, the lead's note and the Inbox item say, in one place. */
  readonly text: string;
}

/** What each choice means for the lead and the owner, in the words the Inbox item shows. */
export const CHOICE_WORDS: Readonly<Record<OwnerChoice, { readonly label: string; readonly description: string }>> = {
  'more-rounds': {
    label: 'More rounds',
    description: 'Start the rounds again with a fresh count (`fy round start`).',
  },
  split: {
    label: 'Split it',
    description: 'Cut the task into smaller tasks and finish each on its own.',
  },
  'change-spec': {
    label: 'Change the spec',
    description: 'The approach or the goals are wrong: the lead rewrites the spec and you approve it again.',
  },
  drop: {
    label: 'Drop it',
    description: 'Stop the work and close the task.',
  },
};

/** The trip as the Board and the owner read it. Total on a parsed trip. */
export const tripOutcome = (trip: BreakerTrip): TripOutcome => {
  const unique = [...new Set(trip.reasons)];
  const reasons = unique.includes('deadline-passed')
    ? ['deadline-passed' as const, ...unique.filter(reason => reason !== 'deadline-passed')]
    : unique;
  return {
    stage: reasons[0] === 'deadline-passed' ? 'failed' : 'stalled',
    reasons,
    text: `${reasons.map(reason => BREAKER_MESSAGES[reason]).join(' ')} (${reasons.join(', ')})`,
  };
};

/** One owner question: the breaker's answer as an Inbox item (a choice among the four). */
export interface TripAsk {
  readonly key: string;
  readonly task: string;
  readonly title: string;
  readonly why: string;
  readonly context: string;
  readonly options: readonly { readonly label: string; readonly description: string; readonly choice: OwnerChoice }[];
}

/** When a trip happened, in words: a trip before any round opened (a deadline that passed first) is "before its first round", never "after round 0". */
export const stoppedWhen = (round: number): string =>
  round === 0 ? 'before its first round' : `after round ${String(round)}`;

export const tripAsk = (input: {
  readonly task: string;
  readonly generation: number;
  readonly round: number;
  readonly outcome: TripOutcome;
  readonly choices: readonly OwnerChoice[];
}): TripAsk => ({
  task: input.task,
  key: `loops.trip:${input.task}:g${String(input.generation)}:${String(input.round)}`,
  title: `${input.task} stopped ${stoppedWhen(input.round)}`,
  why: `${input.outcome.text} The loop does not go on by itself: it needs your choice.`,
  context: `Reasons: ${input.outcome.reasons.join(', ')}. The task is ${input.outcome.stage}. Read the rounds with \`fy round show ${input.task}\`.`,
  options: input.choices.map(choice => ({ choice, ...CHOICE_WORDS[choice] })),
});
