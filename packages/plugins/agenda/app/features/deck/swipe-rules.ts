/**
 * WHAT MAY BE SWIPED (docs/agenda.md "Sort quickly"), decided in ONE pure function over the WHOLE ask as the page read it —
 * never over the list row, which does not say that a yes is risky or that a plugin draws the answer. Only ↓ (Skip) works on
 * every card; ← ↑ → give the card's own answers, and only where {@link swipeKind} says so.
 *
 * It is an ALLOW LIST. A card may be swiped only when ALL of these hold: the whole ask, its notes and its round are read; the
 * message box is EMPTY (words, a file, a place, a quote: with anything in it only Skip works and the buttons act as on the page,
 * so a held answer never carries words); the ask is a plain `choice`, `yesno` or `notice` raised by a ferret, or an open agenda
 * round of type choice or got-it with NO `request` part at all (a held configuration change, a risky yes, a sign-in, …); no
 * other plugin draws its answer; and it offers one to three answers that need no words. Everything else, a kind this file does
 * not know included, is `none`: permissions, secrets, forms, reviews, tasks, anything that lets something happen on the machine.
 */

import { yesNoOrder } from '@ferretry/core-asks/contract';
import type { AskFull } from '../../../contract/index.ts';
import { TYPED_SOMETHING } from './deck-words.ts';

export type SwipeKind = 'none' | 'yesno' | 'options';

/** The directions an answer may take: ← ↑ → (↓ is Skip, never an answer). */
export type AnswerDirection = 'left' | 'up' | 'right';

/** One answer the card draws: what it is and whether it needs the owner's words. */
export interface DeckAnswer {
  readonly key: string;
  readonly label: string;
  readonly needsText: boolean;
  /** The answer carries the version (or the round's etag) it answers, so the machine refuses it if the item changed while it waited. */
  readonly guarded: boolean;
}

/** What the page knows of an agenda round: the part of it that decides a swipe. */
interface DeckRound {
  readonly state: string;
  readonly answering?: true | undefined;
  readonly action: { readonly type: string };
  /** The Request fields the round carries, when it is one. ANY such part means the card is not swiped. */
  readonly request?: unknown;
}

/** Everything the page has read about the open card. `undefined` parts are not read yet. */
export interface DeckFacts {
  /** The whole ask; `undefined` while it is still being read. */
  readonly ask: Pick<AskFull, 'type' | 'state' | 'raisedBy'> | undefined;
  /** The ask was raised by a ferret (it has a sender): a machine's own ask is never swiped. */
  readonly fromFerret: boolean;
  /** The ferret's notes are read (not reading, not failed). */
  readonly notesReady: boolean;
  /** The message box holds nothing: no words, no file, no place, no quote. */
  readonly boxEmpty: boolean;
  /** The answers the card draws, in the order it draws them. */
  readonly answers: readonly DeckAnswer[];
  /** Another plugin draws the answer (a plan card, an input form, its own details). */
  readonly ownedByPlugin: boolean;
  /** An agenda's round; `undefined` while it is read (an agenda is none until then). */
  readonly round: DeckRound | undefined;
  /** What is in the message box is a question to the ferret (after Ask). */
  readonly asking: boolean;
  /** The ask's version and the round's etag as read: a change of either is a different card. */
  readonly version: string;
}

/** The kinds a ferret's own plain ask may have to be swiped. */
const SWIPEABLE: ReadonlySet<string> = new Set(['yesno', 'choice', 'notice']);
/** The round actions that may be swiped. */
const SWIPEABLE_ROUNDS: ReadonlySet<string> = new Set(['choice', 'got-it']);

const MOST = 3;

/** Whether the answers are exactly Yes and No (in any order, any case). */
const isYesNo = (answers: readonly DeckAnswer[]): boolean => {
  if (answers.length !== 2) return false;
  const labels = answers.map(answer => answer.label.trim().toLowerCase()).sort();
  return labels[0] === 'no' && labels[1] === 'yes';
};

export const swipeKind = (facts: DeckFacts): SwipeKind => {
  const { ask, round } = facts;
  if (ask === undefined || !facts.notesReady || ask.state !== 'open') return 'none';
  if (!facts.boxEmpty || facts.asking || facts.ownedByPlugin) return 'none';
  if (ask.type === 'agenda') {
    if (round === undefined || round.state !== 'open' || round.answering === true) return 'none';
    if (round.request !== undefined || !SWIPEABLE_ROUNDS.has(round.action.type)) return 'none';
  } else if (!SWIPEABLE.has(ask.type) || !facts.fromFerret || ask.raisedBy !== 'agent') return 'none';
  if (facts.answers.length === 0 || facts.answers.length > MOST) return 'none';
  if (facts.answers.some(answer => answer.needsText || !answer.guarded)) return 'none';
  return isYesNo(facts.answers) ? 'yesno' : 'options';
};

/** Why a card that could be swiped is not, when the owner is told: the words the card shows. */
export const swipeBlocked = (facts: DeckFacts): string | undefined =>
  facts.boxEmpty && !facts.asking ? undefined : TYPED_SOMETHING;

/**
 * Which answer each direction gives: Yes and No have one fixed place (No ←, Yes →, `yesNoOrder`); otherwise the options list's
 * order is the first ←, the second ↑, the third →, with two options ← and →. Empty for a card that cannot be swiped.
 */
export const swipeMap = (
  kind: SwipeKind,
  answers: readonly DeckAnswer[],
): Readonly<Partial<Record<AnswerDirection, DeckAnswer>>> => {
  if (kind === 'none') return {};
  // Yes and No have one fixed place, read from the rule every surface shares: the first of the pair is ←.
  if (kind === 'yesno') {
    const [left, right] = yesNoOrder(answers, answer => answer.label);
    return left === undefined || right === undefined ? {} : { left, right };
  }
  const [first, second, third] = answers;
  if (first === undefined) return {};
  if (second === undefined) return { up: first };
  return third === undefined ? { left: first, right: second } : { left: first, up: second, right: third };
};

/** What a card looked like at one moment: which version, and which answer each direction gave. */
export interface Snapshot {
  readonly signature: string;
  readonly map: Readonly<Partial<Record<AnswerDirection, DeckAnswer>>>;
}

export const snapshotOf = (facts: DeckFacts): Snapshot => ({
  signature: JSON.stringify([facts.version, facts.answers.map(answer => [answer.key, answer.label])]),
  map: swipeMap(swipeKind(facts), facts.answers),
});

export type Resolved =
  | { readonly kind: 'answer'; readonly answer: DeckAnswer }
  | { readonly kind: 'none' }
  | { readonly kind: 'changed' };

/**
 * A swipe is read against what the card showed when the finger LOCKED, never against what it shows when it lets go: a card
 * rewritten in between (another version, another choice behind the same key) answers nothing.
 */
export const resolveSwipe = (direction: AnswerDirection, held: Snapshot, now: Snapshot): Resolved => {
  if (held.signature !== now.signature) return { kind: 'changed' };
  const answer = held.map[direction];
  return answer === undefined ? { kind: 'none' } : { kind: 'answer', answer };
};

/** The arrow keys of a wide screen mean the same as the swipes. */
export const directionOfKey = (key: string): AnswerDirection | 'down' | undefined =>
  key === 'ArrowLeft'
    ? 'left'
    : key === 'ArrowUp'
      ? 'up'
      : key === 'ArrowRight'
        ? 'right'
        : key === 'ArrowDown'
          ? 'down'
          : undefined;
