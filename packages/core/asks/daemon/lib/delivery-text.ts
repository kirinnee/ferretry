import { type AnswerInput, isOwner } from '../../contract/v2/index.ts';

/**
 * What a ferret is told when its ask is acted on: one short message, typed into its terminal once (the send id is the
 * effect id). It says WHO acted — the owner, or "your lead <id>" — because a lead's act is never the owner's.
 */
export function deliveryText(ref: string, title: string, answer: AnswerInput, by: string): string {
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
  const effect = answer.effect === 'choose' ? 'chose' : answer.effect;
  return `${who} answered ${ref} (${title}): ${effect}${body === '' ? '' : `\n${body}`}`;
}
