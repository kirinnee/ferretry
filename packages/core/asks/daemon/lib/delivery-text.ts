import type { AnswerInput } from '../../contract/v2/index.ts';

/** What a ferret is told when the owner acts on its ask: one short message, typed into its terminal once (the send id is the effect id). */
export function deliveryText(ref: string, title: string, answer: AnswerInput): string {
  const head = `The owner answered ${ref} (${title}):`;
  const body = [
    answer.choice,
    answer.text,
    ...Object.entries(answer.values ?? {}).map(([key, value]) => `${key}: ${value}`),
  ]
    .filter((part): part is string => part !== undefined && part !== '')
    .join('\n');
  if (answer.effect === 'dismiss')
    return `The owner dismissed ${ref} (${title}); no answer is needed.${body === '' ? '' : `\n${body}`}`;
  const effect = answer.effect === 'choose' ? 'chose' : answer.effect;
  return `${head} ${effect}${body === '' ? '' : `\n${body}`}`;
}
