/** The item as it stands on the screen, for a reply that tells the ferret all of it: its title, its question and every choice. */
import { type ReadItem, readItemOf } from '@ferretry/core-asks/contract/v2';
import type { AgendaRound } from './agenda-round.ts';
import { itemPageOf } from './item-page.ts';

interface Shown {
  readonly id: string;
  readonly title: string;
  /** Whom the answer goes to, by name. */
  readonly ferret?: string | undefined;
  /** The answers of an older kind of item, whose title is its question. */
  readonly answers?: readonly { readonly label: string }[];
}

export const itemOnScreen = ({ id, title, ferret, answers = [] }: Shown, round?: AgendaRound): ReadItem => {
  const named = { id, title, ...(ferret === undefined ? {} : { ferret }) };
  if (round === undefined)
    return readItemOf({
      ...named,
      question: title,
      options: answers.map(({ label }) => ({ label })),
    });
  const { action } = round;
  const asked = itemPageOf(round)?.need ?? title;
  return readItemOf({
    ...named,
    round: round.agenda.rounds.length,
    ...(action.type === 'form'
      ? {
          fields: action.fields.map(field => ({
            question: field.label,
            ...('options' in field && field.options !== undefined ? { options: field.options } : {}),
          })),
        }
      : { question: asked, options: action.type === 'choice' ? action.options : [] }),
  });
};
