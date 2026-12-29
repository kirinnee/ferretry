/**
 * THE CARDS OVER THE TABS OF AN ITEM (owner, 28 Dec 2026: "limit it to up to 3 cards (everything else needs to go to content tabs)"). The ferret picks them.
 * One that picks none gets a good default of what is filled: Context, Where we are, What I need from you. Pure: which cards stand, and what is left for "Now".
 * A card is never cut: what is too long for one stands whole in "Now", so no word of an item is lost.
 */
import {
  CONTEXT_CARD,
  cardOf,
  ferretSaysOf,
  itemWords,
  MAX_OVERVIEW_LINES,
  NEED_CARD,
  type OverviewLine,
  paragraphs,
  WHERE_CARD,
} from '@ferretry/core-asks/contract/v2';
import { afterLine } from './after-line.ts';
import type { AgendaRound } from './agenda-round.ts';
import { repeats } from './ask-view.ts';
import type { ItemPageView } from './item-page.ts';

export type CardTone = 'need' | 'where' | 'context' | 'premise' | 'risk';

export interface ItemCard extends OverviewLine {
  readonly tone: CardTone;
}

/** What colour a card has, by its name; the first that fits. */
const TONES: readonly (readonly [RegExp, CardTone])[] = [
  [/\bneed(?:ed|s)?\b/iu, 'need'],
  [/\b(?:risks?|dangers?|warnings?|costs?|blockers?|blocked|problems?)\b/iu, 'risk'],
  [/\b(?:where we are|now|status|progress|done|result)\b/iu, 'where'],
  [/\b(?:premise|decided|decisions?|open|idea|why|because|assum\w+)\b/iu, 'premise'],
  [/\b(?:context|background|wanted|asked|about|what (?:it|this) is)\b/iu, 'context'],
];
/** A name nobody foresaw has the colour of its place, so two cards beside each other are never alike. */
const BY_PLACE: readonly CardTone[] = ['context', 'premise', 'where'];

export const toneOf = (label: string, at: number): CardTone =>
  TONES.find(([name]) => name.test(label))?.[1] ?? (BY_PLACE[at % BY_PLACE.length] as CardTone);

/** The card of a task's result: what its ferret said stands open under the ferret's name. */
export const saysOf = ({ agenda }: Pick<AgendaRound, 'agenda'>): ReturnType<typeof ferretSaysOf> =>
  agenda.links.tasks.length === 0 ? undefined : ferretSaysOf(agenda.context);

/** Nothing but words of a person, as a quote. */
const isQuote = (part: string): boolean => part.split(/\r?\n/u).every(line => /^\s*>/u.test(line));

export interface ItemTop {
  readonly cards: readonly OverviewLine[];
  /** What "Now" still says: every paragraph that stands on no card. */
  readonly told: string | undefined;
  /** A card that only said the title again was left out: the title is then shown whole. */
  readonly inTitle: boolean;
}

export function itemTop({
  round,
  page,
  title,
  notWanted,
  boxed,
}: {
  readonly round: AgendaRound;
  /** The round's own page; an item a part of the program raised may have none. */
  readonly page: ItemPageView | undefined;
  readonly title: string;
  /** Nobody asked for it in their own words (a program's item, a Request): no card may say so. */
  readonly notWanted: boolean;
  /** What it is about stands in the box of what is asked (a yes rests on it), so it is no card. */
  readonly boxed: boolean;
}): ItemTop {
  const { agenda } = round;
  const words: { readonly overview: readonly OverviewLine[]; readonly told: string } =
    page ??
    (() => {
      const { overview, now } = itemWords({
        premise: boxed ? '' : agenda.premise,
        whereWeAre: agenda.whereWeAre,
        context: saysOf(round) === undefined ? agenda.context : undefined,
      });
      return { overview, told: now };
    })();
  // One name stands once: with a Context of the ferret's own, or a second one renamed, the other is the Background.
  const renamed = words.overview.filter(
    ({ label }) => /^about$/iu.test(label) || (notWanted && label === 'You wanted'),
  );
  const taken = new Set(words.overview.map(({ label }) => label.toLowerCase()));
  const free = [CONTEXT_CARD, 'Background', 'More background'].filter(name => !taken.has(name.toLowerCase()));
  const named = words.overview.map(card =>
    renamed.includes(card) ? { ...card, label: free[renamed.indexOf(card)] ?? card.label } : card,
  );
  // "My idea" always stands: nothing else says that nobody asked for it.
  const always = (card: OverviewLine): boolean => card.label === 'My idea' || card.more !== undefined;
  const cards = named.filter(
    (card, at) =>
      always(card) ||
      !repeats(card.text, [title, ...(boxed ? [agenda.premise] : []), ...named.slice(0, at).map(over => over.text)]),
  );
  const told = paragraphs(words.told).filter(part => !cards.some(card => card.text === part.trim()));
  // An answer begins with the person's own words as a quote: they stand under the card's "More", and the first plain paragraph is the card.
  const quotes = told.findIndex(part => !isQuote(part));
  const plain = quotes < 0 ? [] : told.slice(quotes);
  const lead = named.length > 0 ? undefined : cardOf(WHERE_CARD, told.slice(0, quotes + 1).join('\n'));
  // The one text of an item that has nothing else to say stays in "Now": a tab with nothing in it helps nobody.
  const more = plain.length > 1 || page?.type !== 'got-it' || afterLine(agenda.rounds.at(-1)?.after) !== undefined;
  const standing = lead !== undefined && more ? [lead] : cards;
  const left = (standing === cards ? told : plain.slice(1)).join('\n\n');
  return {
    cards: standing,
    told: left === '' ? undefined : left,
    inTitle: named.some(card => !always(card) && repeats(card.text, [title])),
  };
}

/**
 * Where what is needed stands: on a card of its own while there is room and it fits, else as the first words of "Now"; `said` when a card of the ferret's
 * says those words already.
 */
export const needPlace = (
  cards: readonly OverviewLine[],
  need: string | undefined,
): 'card' | 'now' | 'said' | undefined => {
  if (need === undefined) return undefined;
  if (cards.some(card => repeats(need, [card.text]))) return 'said';
  const named = cards.some(card => toneOf(card.label, 0) === 'need');
  return !named && cards.length < MAX_OVERVIEW_LINES && cardOf(NEED_CARD, need)?.text === need.trim() ? 'card' : 'now';
};

export const withTones = (cards: readonly OverviewLine[]): readonly ItemCard[] =>
  cards.map((card, at) => ({ ...card, tone: toneOf(card.label, at) }));
