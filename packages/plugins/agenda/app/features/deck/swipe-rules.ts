/**
 * WHAT MAY BE SWIPED (docs/agenda.md "Sort quickly"), decided in ONE pure function over the WHOLE ask as the page read it —
 * never over the list row, which does not say that a yes is risky or that a plugin draws the answer. Only ↓ (Next)
 * works on every card; ← ↑ → give the card's own answers, and only where {@link swipeKind} says so.
 *
 * `none` (only ↓): anything still being read, an unknown kind, every permission, a secret (`input`), a form, an answer that needs
 * words, more than three options, a plugin's own card, a round that is not open or takes a form, a Request whose yes needs typed
 * words (`request.match`), and a question waiting in the message box.
 */

import { yesNoOrder } from '@ferretry/core-asks/contract';
import type { AskFull } from '../../../contract/index.ts';

export type SwipeKind = 'none' | 'yesno' | 'options';

/** The directions an answer may take: ← ↑ → (↓ is Next, never an answer). */
export type AnswerDirection = 'left' | 'up' | 'right';

/** One answer the card draws: what it is and whether it needs the owner's words. */
export interface DeckAnswer {
  readonly key: string;
  readonly label: string;
  readonly needsText: boolean;
}

/** What the page knows of an agenda round: the part of it that decides a swipe. */
export interface DeckRound {
  readonly state: string;
  readonly answering?: true | undefined;
  readonly action: { readonly type: string };
  /** The Request fields the round carries, when it is one: a `match` is a yes that needs typed words. */
  readonly request?: { readonly match?: unknown } | undefined;
}

/** Everything the page has read about the open card. `undefined` parts are not read yet. */
export interface DeckFacts {
  /** The whole ask; `undefined` while it is still being read. */
  readonly ask: Pick<AskFull, 'type' | 'state'> | undefined;
  /** The ferret's notes are still being read, or could not be. */
  readonly notesReady: boolean;
  /** The answers the card draws, in the order it draws them. */
  readonly answers: readonly DeckAnswer[];
  /** Another plugin draws the answer (a plan card, an input form, its own details). */
  readonly ownedByPlugin: boolean;
  /** An agenda's round; `undefined` while it is read (an agenda is none until then). */
  readonly round: DeckRound | undefined;
  /** What is in the message box is a question to the ferret (after Ask). */
  readonly asking: boolean;
}

/** Kinds that may be swiped when they offer words-free answers. Anything else, known or not, is `none`. */
const SWIPEABLE: ReadonlySet<string> = new Set(['yesno', 'choice', 'notice', 'task', 'review', 'agenda']);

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
  if (facts.ownedByPlugin || !SWIPEABLE.has(ask.type)) return 'none';
  if (facts.asking) return 'none';
  if (ask.type === 'agenda') {
    if (round === undefined || round.state !== 'open' || round.answering === true) return 'none';
    if (round.request?.match !== undefined) return 'none';
    if (round.action.type === 'form') return 'none';
  }
  if (facts.answers.length === 0 || facts.answers.length > MOST) return 'none';
  if (facts.answers.some(answer => answer.needsText)) return 'none';
  return isYesNo(facts.answers) ? 'yesno' : 'options';
};

/** Why a card cannot be swiped, when the owner is asking: the words the card may show; `undefined` where nothing needs saying. */
export const swipeBlocked = (facts: DeckFacts): string | undefined =>
  facts.asking ? 'Send or clear your question first' : undefined;

/**
 * Which answer each direction gives: Yes and No have one fixed place (No ←, Yes →); otherwise the options list's order is the
 * first ←, the second ↑, the third →, with two options ← and →. Empty for a card that cannot be swiped.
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
