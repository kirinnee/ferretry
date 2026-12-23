import { formWords } from '../../contract/snapshot/agenda-form.ts';
import type { AgendaFormField } from '../../contract/snapshot/agenda.ts';
import { type AnswerInput, isOwner } from '../../contract/v2/index.ts';

/**
 * What a ferret is told when its ask is acted on: one short message, typed into its terminal once (the send id is the
 * effect id). It says WHO acted — the owner, or "your lead <id>" — because a lead's act is never the owner's.
 *
 * A form reply that is given the form's `fields` reads as the numbered answer, one line a field in the form's order, and a field the
 * owner left empty says `(skipped)` (`formWords`): an absent line would leave the ferret unable to tell "left empty" from "not looked at".
 * Without fields it prints the answered ones only, as it always did.
 */
export function deliveryText(
  ref: string,
  title: string,
  answer: AnswerInput,
  by: string,
  fields?: readonly AgendaFormField[],
): string {
  const who = isOwner(by) ? 'The owner' : `Your lead ${by}`;
  const body = [
    answer.choice,
    answer.text,
    ...(fields !== undefined && answer.values !== undefined
      ? [
          formWords(
            fields,
            // A blank single value is a field left empty (the daemon accepts it as that), so it is no answer here.
            Object.entries(answer.values)
              .filter(([, picked]) => typeof picked !== 'string' || picked.trim() !== '')
              .map(([id, picked]) => ({ id, picked: typeof picked === 'string' ? picked : [...picked] })),
          ),
        ]
      : Object.entries(answer.values ?? {}).map(
          ([key, value]) => `${key}: ${typeof value === 'string' ? value : value.join(', ')}`,
        )),
  ]
    .filter((part): part is string => part !== undefined && part !== '')
    .join('\n');
  if (answer.effect === 'dismiss')
    return `${who} dismissed ${ref} (${title}); no answer is needed.${body === '' ? '' : `\n${body}`}`;
  const effect = answer.effect === 'choose' ? 'chose' : answer.effect;
  return `${who} answered ${ref} (${title}): ${effect}${body === '' ? '' : `\n${body}`}`;
}
