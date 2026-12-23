/**
 * A FINISHED ITEM (pure): the words `done --result` leaves on an item, and the mark that says it is finished.
 *
 * The mark lives in what the row already stores: the first line of its words (`why`, and so its `summary`, which a list read
 * carries). No column. `fy tidy` keeps an item that carries it (plugins/tidy/daemon/lib/plan.ts), because it waits for the owner's Got it.
 */

export const FINISHED_LEAD = 'Finished:';
export const UNANSWERED_LEAD = 'You did not answer this:';

/** What the owner decided, in one plain line, or `undefined` when he decided nothing. */
export function decidedLine(
  answer: { readonly effect: string; readonly choice?: string; readonly text?: string } | undefined,
  labelOf: (choice: string) => string | undefined,
): string | undefined {
  if (answer === undefined) return undefined;
  switch (answer.effect) {
    case 'choose': {
      const label = answer.choice === undefined ? undefined : (labelOf(answer.choice) ?? answer.choice);
      return label === undefined ? undefined : `You chose ${label}.`;
    }
    case 'approve':
      return 'You approved it.';
    case 'reject':
      return 'You refused it.';
    case 'good':
      return 'You said it was good.';
    case 'clarify':
      return answer.text === undefined ? 'You replied.' : `You replied: ${answer.text}`;
    default:
      return undefined;
  }
}

/**
 * The words of a finished item. Answered (or an update): the result, then what he decided. Never answered: the first line says so and
 * quotes the question, then the result.
 */
export function finishedWords(input: {
  readonly result: string;
  readonly question: string;
  readonly decided: string | undefined;
  readonly answered: boolean;
}): string {
  const result = input.result.trim();
  if (!input.answered) return `${UNANSWERED_LEAD} ${input.question.trim()}\n\n${FINISHED_LEAD} ${result}`;
  return [`${FINISHED_LEAD} ${result}`, ...(input.decided === undefined ? [] : [input.decided])].join('\n\n');
}

/** Whether an item's words (or its list summary) are a finished item's. */
export const isFinishedWords = (words: string | undefined): boolean =>
  words !== undefined && (words.startsWith(FINISHED_LEAD) || words.startsWith(UNANSWERED_LEAD));
