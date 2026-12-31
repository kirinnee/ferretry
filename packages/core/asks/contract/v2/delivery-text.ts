import { formFieldName, formWords } from '../snapshot/agenda-form.ts';
import type { AgendaFormField } from '../snapshot/agenda.ts';
import { isOwner } from './authority.ts';
import { COMMIT_ORDER, COMMIT_PRESS } from './commit-press.ts';
import type { AnswerInput } from './input.ts';
import { ASKED_TAIL, askedLines, asksOf, fencedWords, lineOf, TOLD_TAIL } from './reply-part.ts';
import type { ReplyItem } from './reply-item.ts';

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

/** How the head says that the owner typed an answer of their own. Before, it said `clarify`, which a ferret took for a word of the owner's; a chat keeps such heads. */
export const OWN_WORDS = 'in their own words';

export function deliveryText(
  ref: string,
  title: string,
  answer: AnswerInput,
  by: string,
  fields?: readonly AgendaFormField[],
  steps?: StepsNote,
  /** The label of the picked option as the owner saw it, when the item holds one: said as `label (id)`; the answer itself keeps the id. */
  choiceLabel?: string,
  /**
   * The item as the person READ it: its question and ALL its choices, the pressed one marked, said after a blank line (`reply-part.ts`). Without it
   * the text is letter for letter what it always was. The title is one line either way: a ferret's words never start a line of ours.
   */
  item?: ReplyItem,
): string {
  // What a ferret wrote (the title, the label of the pick) is ONE line and never nothing; the person's words stand whole, behind a marker when their
  // own lines could be taken for ours.
  // In the owner's own words an answer may be a wish that only came while the item waited: the ferret is told so behind the title.
  const tail =
    item === undefined || answer.effect !== 'clarify' || answer.text === undefined || !isOwner(by)
      ? ''
      : `) (${asksOf(item) ? ASKED_TAIL : TOLD_TAIL}`;
  const text = told(
    ref,
    `${lineOf(title)}${tail}`,
    answer,
    by,
    fields,
    steps,
    choiceLabel === undefined ? undefined : lineOf(choiceLabel),
  );
  if (item === undefined) return text;
  const valuesOfField = (id: string): readonly string[] => {
    // A field may be named like an Object property (`constructor`): only the form's own values count.
    const value = answer.values !== undefined && Object.hasOwn(answer.values, id) ? answer.values[id] : undefined;
    return value === undefined ? [] : typeof value === 'string' ? [value] : [...value];
  };
  // A permission is pressed as Approve or Reject (its effect), a choice by its id; a form's pick belongs to ITS field alone (two fields may share a label).
  const pressed = [...(answer.choice === undefined ? [] : [answer.choice]), answer.effect];
  const added = askedLines(item, question =>
    question.id === undefined ? [...pressed, ...Object.values(answer.values ?? {}).flat()] : valuesOfField(question.id),
  );
  return added.length === 0 ? text : [text, '', ...added].join('\n');
}

function told(
  ref: string,
  title: string,
  answer: AnswerInput,
  by: string,
  fields?: readonly AgendaFormField[],
  steps?: StepsNote,
  choiceLabel?: string,
): string {
  const who = isOwner(by) ? 'The owner' : `Your lead ${by}`;
  // One send, two parts: what a form (a to-do is one) says, then the words beside it, last and marked, so neither is read as the other.
  const beside = answer.effect === 'done' && (answer.values !== undefined || steps !== undefined);
  const untouched = (answer.fromBefore ?? []).map(id => {
    const field = fields?.find(each => each.id === id);
    return field === undefined ? lineOf(id) : lineOf(formFieldName(field));
  });
  const last = [
    ...(untouched.length === 0 ? [] : [`From an earlier round, not touched now: ${untouched.join(', ')}`]),
    ...(beside && answer.text !== undefined ? [fencedWords(answer.text, IN_THE_BOX)] : []),
    ...(answer.effect === 'clarify' && fields !== undefined && steps === undefined ? [FORM_NOT_FILLED_IN] : []),
  ]
    .map(line => `\n${line}`)
    .join('');
  const body = [
    answer.choice !== undefined && choiceLabel !== undefined && choiceLabel !== answer.choice
      ? `${choiceLabel} (${answer.choice})`
      : answer.choice,
    answer.effect === 'choose' && answer.choice === COMMIT_PRESS ? COMMIT_ORDER : undefined,
    beside || answer.text === undefined ? undefined : fencedWords(answer.text),
    // a to-do is told by its steps (done / still open), so neither the form words nor the `steps` pick are said twice
    ...(fields !== undefined && answer.values !== undefined && steps === undefined
      ? [
          formWords(
            // A field's name and the label of an option are a ferret's: ONE line each (a name may hold U+2028 or U+2029), so none of them starts a line of its own.
            fields.map(field => ({ ...field, name: lineOf(formFieldName(field)) })),
            // A blank single value is a field left empty (the daemon accepts it as that), so it is no answer here.
            Object.entries(answer.values)
              .filter(([, picked]) => typeof picked !== 'string' || picked.trim() !== '')
              .map(([id, picked]) => {
                const ferrets = fields.find(field => field.id === id)?.type !== 'text';
                const one = (value: string): string => (ferrets ? lineOf(value) : value);
                return { id, picked: typeof picked === 'string' ? one(picked) : picked.map(one) };
              }),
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
        : answer.effect === 'clarify'
          ? OWN_WORDS
          : answer.effect;
  const words = (list: readonly string[]): string => list.map(each => `«${lineOf(each)}»`).join(', ');
  const ticks =
    steps === undefined
      ? ''
      : `\ndone: ${steps.done.length === 0 ? 'none' : words(steps.done)}\nstill open: ${steps.open.length === 0 ? 'none' : words(steps.open)}`;
  return `${who} answered ${ref} (${title}): ${effect}${body === '' ? '' : `\n${body}`}${ticks}${last}`;
}
