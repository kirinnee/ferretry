/**
 * A start whose first turn did not get into its pane, told by the runner's CLOSED failure (`runnerDeliveryFailure`): what a
 * person reads, with the next step, and what the daemon log keeps. The harness's own sentence (`Harness.startFailure`) is
 * better when it has one and wins. Pure. Nothing the pane or the runner's error text says is in either: a composer's draft
 * and a pane's last words can hold anything.
 */
import { runnerDeliveryFailure, type RunnerDeliveryFailure } from '../../../contract/index.ts';

const UNTYPED = "the ferret's assigned task could not be typed into its pane";
const NOT_STARTED = 'so it was not started';

const NOT_READY = {
  dialog: `${UNTYPED}: its agent was waiting on a question of its own, ${NOT_STARTED}. Start an interactive one without a task, answer the question in its terminal, then send the task`,
  busy: `${UNTYPED}: its agent did not come to its prompt in time, ${NOT_STARTED}. Start it again; if it happens twice, start an interactive one without a task and look at its terminal`,
  exited: `${UNTYPED}: its agent ended before it came to its prompt, ${NOT_STARTED}. Run the agent in a terminal on this machine to see why`,
} as const;

function sentenceOf(failure: RunnerDeliveryFailure | undefined): string {
  switch (failure?.kind) {
    case 'not_ready':
      return NOT_READY[failure.why];
    case 'composer_occupied':
    case 'composer_unreadable':
      return `${UNTYPED}: its input box was not empty or could not be read, ${NOT_STARTED}. Start it again`;
    case 'held':
      return `${UNTYPED}: typing into terminals is on hold on this machine, ${NOT_STARTED}. Start it again when the hold is over`;
    case 'unconfirmed':
      return "the ferret's assigned task was typed into its pane but its agent did not take it, so the ferret was stopped. The agent may have opened a question of its own: start an interactive one without a task and look at its terminal";
    case undefined:
      return `${UNTYPED}, ${NOT_STARTED}`;
  }
}

/** The closed words for the log: the kind, and its own closed detail where it has one. */
function detailOf(failure: RunnerDeliveryFailure | undefined): string | undefined {
  if (failure?.kind === 'not_ready') return failure.why;
  if (failure?.kind === 'held') return failure.code;
  return failure?.kind === 'unconfirmed' && failure.stranded ? 'stranded' : undefined;
}

export interface UntypedStart {
  readonly sentence: string;
  readonly fields: Readonly<Record<string, string>>;
}

/** `explained`: the harness's own fixed sentence for the screen the pane last showed, when it knew that screen. */
export function untypedStart(ferret: string, error?: unknown, explained?: string): UntypedStart {
  const failure = runnerDeliveryFailure(error);
  const detail = detailOf(failure);
  return {
    sentence: explained ?? sentenceOf(failure),
    fields: {
      ferret,
      failure: failure?.kind ?? 'unknown',
      ...(detail === undefined ? {} : { detail }),
      ...(error instanceof Error ? { error: error.name } : {}),
      ...(explained === undefined ? {} : { explained }),
    },
  };
}
