/**
 * WHEN WORDS WRITTEN IN A CHAT ANSWER AN ITEM, away from its page. Only where they are surely the answer to what is asked NOW: a question of the ferret's own that is
 * no heavy one, and words that were begun under it (`hooks/use-begun-under.ts`). In every other case they go to the ferret with the item and press nothing.
 */
import { titleSaysHeavy } from '@ferretry/core-asks/contract/v2';
import type { AskFull } from '../../contract/index.ts';
import { type AgendaRound, takesWords } from './agenda-round.ts';
import { askedOf } from './item-page.ts';
import { itemOnScreen } from './reply-item.ts';

/** What an item asks now, in one line that changes with it; `undefined` until it was read. */
export const askedNow = (
  title: string,
  shown: AskFull | undefined,
  ready: AgendaRound | undefined,
): string | undefined => (ready === undefined ? shown && `${title} ${shown.version}` : askedOf(title, ready));

/** An older kind of question takes a press, and so does one whose title, question or buttons speak of money, deleting or going public. */
export const wordsMayAnswer = (title: string, shown: AskFull, ready: AgendaRound | undefined): ready is AgendaRound =>
  ready !== undefined &&
  takesWords(shown.raisedBy, ready) &&
  ![
    title,
    ...itemOnScreen(shown, ready).questions.flatMap(({ question: asks, choices: each }) => [
      asks,
      ...each.map(choice => choice.label),
    ]),
  ].some(titleSaysHeavy);
