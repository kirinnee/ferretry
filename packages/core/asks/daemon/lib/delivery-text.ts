import { type AnswerInput, isOwner } from '../../contract/v2/index.ts';

/**
 * What a ferret is told when its ask is acted on: one short message, typed into its terminal once (the send id is the
 * effect id). It says WHO acted — the owner, or "your lead <id>" — because a lead's act is never the owner's.
 */
/** The steps of a to-do and which of them he ticked: what the ferret is told besides his words (an empty send must never read as "all done"). */
export interface StepsNote {
  readonly done: readonly string[];
  readonly open: readonly string[];
}

export function deliveryText(ref: string, title: string, answer: AnswerInput, by: string, steps?: StepsNote): string {
  const who = isOwner(by) ? 'The owner' : `Your lead ${by}`;
  const body = [
    answer.choice,
    answer.text,
    ...Object.entries(answer.values ?? {}).map(
      ([key, value]) => `${key}: ${typeof value === 'string' ? value : value.join(', ')}`,
    ),
  ]
    .filter((part): part is string => part !== undefined && part !== '')
    .join('\n');
  if (answer.effect === 'dismiss')
    return `${who} dismissed ${ref} (${title}); no answer is needed.${body === '' ? '' : `\n${body}`}`;
  // "done" only when nothing is open: with steps still open it is a send, and the ferret is told which are which.
  const effect =
    answer.effect === 'choose'
      ? 'chose'
      : answer.effect === 'done' && steps !== undefined && steps.open.length > 0
        ? 'sent, not everything is done'
        : answer.effect;
  const words = (list: readonly string[]): string => list.map(each => `«${each}»`).join(', ');
  const ticks =
    steps === undefined
      ? ''
      : `\ndone: ${steps.done.length === 0 ? 'none' : words(steps.done)}\nstill open: ${steps.open.length === 0 ? 'none' : words(steps.open)}`;
  return `${who} answered ${ref} (${title}): ${effect}${body === '' ? '' : `\n${body}`}${ticks}`;
}
