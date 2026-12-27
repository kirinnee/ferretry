import { formFieldName, formWords } from '../snapshot/agenda-form.ts';
import type { AgendaFormField } from '../snapshot/agenda.ts';
import { isOwner } from './authority.ts';
import { COMMIT_ORDER, COMMIT_PRESS } from './commit-press.ts';
import type { AnswerInput } from './input.ts';

/**
 * What a ferret is told when its ask is acted on: one short message, typed into its terminal once (the send id is the
 * effect id). It says WHO acted — the owner, or "your lead <id>" — because a lead's act is never the owner's.
 *
 * A form reply that is given the form's `fields` reads as the numbered answer, one line a field in the form's order, and a field the
 * owner left empty says `(skipped)` (`formWords`): an absent line would leave the ferret unable to tell "left empty" from "not looked at".
 * Without fields it prints the answered ones only, as it always did.
 */
/** The steps of a to-do and which of them he ticked: what the ferret is told besides his words (an empty send must never read as "all done"). */
export interface StepsNote {
  readonly done: readonly string[];
  readonly open: readonly string[];
}

/** What stands before the words that came out of the message box, when a form or a to-do was sent with them: they fill no field. */
const IN_THE_BOX = 'In the message box: ';

/** Said last when the owner answered a form in words alone: the fields are not answered, none counts as picked, and the ferret decides. */
export const FORM_NOT_FILLED_IN = '(The form is not filled in: these words are the whole answer.)';

export function deliveryText(
  ref: string,
  title: string,
  answer: AnswerInput,
  by: string,
  fields?: readonly AgendaFormField[],
  steps?: StepsNote,
  /** The label of the picked option as the owner saw it, when the item holds one: said as `label (id)`; the answer itself keeps the id. */
  choiceLabel?: string,
): string {
  const who = isOwner(by) ? 'The owner' : `Your lead ${by}`;
  // One send, two parts: what a form (a to-do is one) says, then the words beside it, last and marked, so neither is read as the other.
  const beside = answer.effect === 'done' && (answer.values !== undefined || steps !== undefined);
  const untouched = (answer.fromBefore ?? []).map(id => {
    const field = fields?.find(each => each.id === id);
    return field === undefined ? id : formFieldName(field);
  });
  const last = [
    ...(untouched.length === 0 ? [] : [`From an earlier round, not touched now: ${untouched.join(', ')}`]),
    ...(beside && answer.text !== undefined ? [`${IN_THE_BOX}${answer.text}`] : []),
    ...(answer.effect === 'clarify' && fields !== undefined && steps === undefined ? [FORM_NOT_FILLED_IN] : []),
  ]
    .map(line => `\n${line}`)
    .join('');
  const body = [
    answer.choice !== undefined && choiceLabel !== undefined && choiceLabel !== answer.choice
      ? `${choiceLabel} (${answer.choice})`
      : answer.choice,
    answer.effect === 'choose' && answer.choice === COMMIT_PRESS ? COMMIT_ORDER : undefined,
    beside ? undefined : answer.text,
    // a to-do is told by its steps (done / still open), so neither the form words nor the `steps` pick are said twice
    ...(fields !== undefined && answer.values !== undefined && steps === undefined
      ? [
          formWords(
            fields,
            // A blank single value is a field left empty (the daemon accepts it as that), so it is no answer here.
            Object.entries(answer.values)
              .filter(([, picked]) => typeof picked !== 'string' || picked.trim() !== '')
              .map(([id, picked]) => ({ id, picked: typeof picked === 'string' ? picked : [...picked] })),
          ),
        ]
      : Object.entries(answer.values ?? {})
          .filter(([key]) => steps === undefined || key !== 'steps')
          .map(([key, value]) => `${key}: ${typeof value === 'string' ? value : value.join(', ')}`)),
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
  return `${who} answered ${ref} (${title}): ${effect}${body === '' ? '' : `\n${body}`}${ticks}${last}`;
}
