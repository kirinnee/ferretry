/**
 * WHAT ASKS SAYS ON A COMPUTER'S FIRST PAGE (`home.needs`) WHEN AGENDA IS OFF, as pure decisions over the cards the Requests
 * modal already lists (a code or password to type, a secret to allow, a sign-in to approve): one line per card still waiting,
 * the oldest first like the modal's own queue, cut at {@link HOME_REQUEST_CAP} with one line for the rest.
 *
 * A ferret's own question or permission is NOT here: it is only readable one ferret at a time, so with Agenda off it stays on
 * the "Waiting on you" screen and in the ferret's chat.
 */
import type { RequestCard } from '@ferretry/app';
import { orderCards } from '../requests/requests-model.ts';

/** The most card lines before one line says how many more wait. */
export const HOME_REQUEST_CAP = 4;

export interface HomeRequestLine {
  readonly key: string;
  readonly tone: 'warn' | 'accent';
  readonly title: string;
  readonly why: string;
  /** The ask the Requests modal opens (`openRequest`). */
  readonly ask: string;
  /** A notice (a phone approval, a sign-in code) is looked at and done elsewhere: there is nothing to answer here. */
  readonly act: 'Answer' | 'Look';
}

const plural = (count: number, one: string, many: string): string => `${String(count)} ${count === 1 ? one : many}`;

/** The cards that still wait and can be opened by name, in the modal's order. */
const waitingCards = (cards: readonly RequestCard[]): readonly (RequestCard & { readonly ask: string })[] =>
  orderCards(cards).filter((card): card is RequestCard & { readonly ask: string } => card.ask !== undefined);

/**
 * How many of the `others` the machine counts (asks on the owner that are no question and no notice) no card here explains. Only a
 * card that is DRAWN and COUNTED explains one: a card already answered is no line, and a card raised as a notice (a phone approval)
 * is not in the count, so taking either away would hide a ferret that waits.
 */
export const unexplainedBy = (cards: readonly RequestCard[], others: number): number =>
  Math.max(0, others - waitingCards(cards).filter(card => card.raisedAsNotice !== true).length);

export function homeRequestLines(cards: readonly RequestCard[]): readonly HomeRequestLine[] {
  const waiting = waitingCards(cards);
  const shown: HomeRequestLine[] = waiting.slice(0, HOME_REQUEST_CAP).map(card => ({
    key: card.key,
    tone: card.runsOutAt === undefined ? 'accent' : 'warn',
    title: card.title,
    why: card.runsOutAt === undefined ? 'It waits for your answer.' : 'It runs out soon.',
    ask: card.ask,
    act: card.raisedAsNotice === true ? 'Look' : 'Answer',
  }));
  const rest = waiting.slice(HOME_REQUEST_CAP);
  const next = rest[0];
  return next === undefined
    ? shown
    : [
        ...shown,
        {
          key: 'requests-more',
          tone: 'accent',
          title: `${plural(rest.length, 'more request', 'more requests')} ${rest.length === 1 ? 'waits' : 'wait'} for you`,
          why: rest.some(card => card.runsOutAt !== undefined)
            ? 'One of them runs out soon. They open one after the other.'
            : 'They open one after the other.',
          ask: next.ask,
          act: 'Answer',
        },
      ];
}
