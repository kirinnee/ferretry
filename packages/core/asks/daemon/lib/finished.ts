/**
 * A FINISHED ITEM (pure): the words `done --result` leaves on an item, and the fact that it is finished.
 *
 * The fact is NEVER in the item's words (a ferret can type any sentence). The daemon writes it into the version row it adds when it
 * finishes the item: `ask_versions.content_json` gains `finished: { answered }`. No column, no table. Every reader of that JSON
 * names the keys it wants (`json_extract(content_json, '$.why')`, `versionContent`, `previous.ts`), so an extra key is ignored,
 * also by the program of today. The fact is read from the NEWEST version row (`ORDER BY v DESC LIMIT 1`; an answer or an archive moves
 * `asks.version` without a row of their own). A later `put` writes a newer row without the key, which clears it.
 */

export interface FinishedMark {
  /** The owner answered the question (or it was an update): false = he never did. */
  readonly answered: boolean;
}

const UNANSWERED_LEAD = 'You did not answer this:';
const FINISHED_LEAD = 'Finished:';

/** The `content_json` of the finishing version row: the words as written, plus the fact. */
export const withFinished = (content: Record<string, unknown>, answered: boolean): Record<string, unknown> => ({
  ...content,
  finished: { answered } satisfies FinishedMark,
});

/** The fact in a stored `content_json` text, or `undefined` (a row of today's program, a broken text, a wrong shape). */
export function finishedOf(contentJson: string | null | undefined): FinishedMark | undefined {
  if (contentJson === null || contentJson === undefined) return undefined;
  try {
    const found = (JSON.parse(contentJson) as { finished?: { answered?: unknown } }).finished;
    return typeof found?.answered === 'boolean' ? { answered: found.answered } : undefined;
  } catch {
    return undefined;
  }
}

/** What the owner decided, in plain words (his typed words and a form's values included), or `undefined` when he decided nothing. */
export function decidedLine(
  answer:
    | {
        readonly effect: string;
        readonly choice?: string | undefined;
        readonly text?: string | undefined;
        readonly values?: Readonly<Record<string, string | readonly string[]>> | undefined;
      }
    | undefined,
  labelOf: (choice: string) => string | undefined,
  fieldLabel: (id: string) => string = id => id,
): string | undefined {
  if (answer === undefined) return undefined;
  const typed = answer.text === undefined ? '' : ` You added: ${answer.text}`;
  switch (answer.effect) {
    case 'choose': {
      const label = answer.choice === undefined ? undefined : (labelOf(answer.choice) ?? answer.choice);
      return label === undefined ? undefined : `You chose ${label}.${typed}`;
    }
    case 'approve':
      return `You approved it.${typed}`;
    case 'reject':
      return `You refused it.${typed}`;
    case 'good':
      return `You said it was good.${typed}`;
    case 'clarify':
      return answer.text === undefined ? 'You replied.' : `You replied: ${answer.text}`;
    case 'done': {
      const values = Object.entries(answer.values ?? {}).map(
        ([id, value]) => `- ${fieldLabel(id)}: ${typeof value === 'string' ? value : value.join(', ')}`,
      );
      if (values.length > 0) return `You filled it in:\n${values.join('\n')}${typed}`;
      return answer.text === undefined ? 'You marked it done.' : `You marked it done: ${answer.text}`;
    }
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
