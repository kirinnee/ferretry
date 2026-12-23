/**
 * WHAT A BREAKER TRIP DOES (E11; pure). The rule that decides a trip is Part C's `evaluateBreaker`; this file only turns its answer
 * into what the runner owes the Board and the owner:
 *
 *  - the task's stage: `failed` when the deadline is among the reasons (the work model: a task whose deadline passed FAILS and says
 *    why), `stalled` otherwise;
 *  - one sentence that keeps EVERY reason, each once and in the rule's own order, deadline first when it is there: a trip for the
 *    round cap and the deadline together must still name the deadline (C r2-gpt, C r2 #7);
 *  - the owner's item: a stalled task is HELD for the owner, and the item that offers him the choices is raised by the OWNER-ITEMS
 *    reconcile (`../items/`) while the Board's hold stands, under the key {@link heldAskKey} (never by this outbox). The choices are three:
 *    More rounds, New spec, Drop it. The fourth stored choice (Split) has no code behind it, so it is kept in `BreakerTripSchema` (stored
 *    rows need it) and never offered.
 */
import {
  BREAKER_MESSAGES,
  type BreakerReason,
  type BreakerTrip,
  heldAskKey,
  type OwnerChoice,
} from '../../../contract/index.ts';
import { SHOWN_COMMANDS } from '../../../contract/shown-commands.ts';

type TripStage = 'stalled' | 'failed';

export interface TripOutcome {
  readonly stage: TripStage;
  /** Every reason once, the deadline first when it is one. */
  readonly reasons: readonly BreakerReason[];
  /** What the task's history, the lead's note and the Inbox item say, in one place. */
  readonly text: string;
}

/** The choices the owner is OFFERED, in order: Split has no code behind it, so it is stored but never offered. */
export const OFFERED_CHOICES = ['more-rounds', 'change-spec', 'drop'] as const satisfies readonly OwnerChoice[];
export type OfferedChoice = (typeof OFFERED_CHOICES)[number];

/** What each choice means for the lead and the owner, in the words the owner's item shows. */
export const CHOICE_WORDS: Readonly<Record<OwnerChoice, { readonly label: string; readonly description: string }>> = {
  'more-rounds': {
    label: 'More rounds',
    description:
      'The task goes back to work; the lead then starts the rounds again with a fresh count.',
  },
  split: {
    label: 'Split it',
    description: 'Not offered: there is no code behind it.',
  },
  'change-spec': {
    label: 'New spec',
    description:
      'The approach or the goals are wrong: the task is parked, and the lead writes a new spec.',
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

/** The key of the Board's hold (what its owner-disposition route is told); the owner's item has its own, {@link heldAskKey}. */
export const tripKey = (task: string, generation: number, round: number): string =>
  `loops.trip:${task}:g${String(generation)}:${String(round)}`;

export const tripAsk = (input: {
  readonly task: string;
  readonly generation: number;
  readonly round: number;
  readonly outcome: TripOutcome;
  readonly choices: readonly OwnerChoice[];
  readonly board: { readonly moved: boolean; readonly reason?: string };
}): TripAsk => ({
  task: input.task,
  key: heldAskKey(input.task, input.generation, input.round),
  title: `${input.task} stopped ${stoppedWhen(input.round)}`,
  why: `${input.outcome.text} The loop does not go on by itself: it needs your choice. Use the buttons on the item (More rounds, New spec, Drop it), or type \`${SHOWN_COMMANDS.taskStageWork(input.task)}\` for more rounds, or \`${SHOWN_COMMANDS.taskDrop(input.task)}\` to drop it.`,
  context: `Reasons: ${input.outcome.reasons.join(', ')}. ${input.board.moved ? `The task is ${input.outcome.stage}.` : `The Board did not move the task to ${input.outcome.stage}: ${input.board.reason ?? 'the Board said no'}.`} Read the rounds with \`${SHOWN_COMMANDS.roundShow(input.task)}\`.`,
  options: input.choices
    .filter((choice): choice is OfferedChoice => (OFFERED_CHOICES as readonly string[]).includes(choice))
    .map(choice => ({ choice, ...CHOICE_WORDS[choice] })),
});
