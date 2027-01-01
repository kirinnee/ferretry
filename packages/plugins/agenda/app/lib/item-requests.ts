/**
 * THE REQUESTS AN ITEM SHOWS (owner, 28 Dec 2026: "all requests can be cards and be embeded in agenda ... the bottom bottoms can be linked to the request
 * directly"). The machine says which and how each stands (`AgendaRead.requests`): numbers, never words. The card itself is the one every place draws
 * (`RequestHere` in the shell), found by its number. PURE.
 */
import { requestEndedByPerson, type ShownRequest } from '@ferretry/core-asks/contract/v2';
import type { AgendaRound } from './agenda-round.ts';
import { actsWait, itemActTab, type ItemActs } from './item-acts.ts';
import { itemPageOf } from './item-page.ts';

export interface ItemRequests {
  /** In the item's own order, over ones too. */
  readonly each: readonly ShownRequest[];
  /**
   * The one whose own buttons ARE the bottom buttons: the item has exactly one, shows no document to approve and asks nothing itself. It goes by what the item
   * HAS, not by what still waits, so a button never jumps to the bottom under a finger when another one is done.
   */
  readonly bottom: ShownRequest | undefined;
  readonly waits: boolean;
}

export { requestEnd } from '@ferretry/core-asks/contract/v2';

const NONE: ItemRequests = { each: [], bottom: undefined, waits: false };

export function itemRequestsOf(read: AgendaRound | undefined, acts: Pick<ItemActs, 'each'>): ItemRequests {
  const each = read?.requests;
  if (read === undefined || !Array.isArray(each) || each.length === 0) return NONE;
  const alone = each.length === 1 && acts.each.length === 0 && read.action.type === 'got-it';
  return { each, bottom: alone ? each[0] : undefined, waits: each.some(one => one.state === 'open') };
}

/** Whether a yes waits on this item: to a document or to a Request it shows. Then words are a message about it, and its own "Got it" is no answer: it stays, with its buttons. */
export const yesWaits = (acts: ItemActs, requests: Pick<ItemRequests, 'waits'>): boolean =>
  actsWait(acts) || requests.waits;

/** Whether the thing in a tab has buttons of its own there, and whether it still waits for them; nothing for every other tab, and for the one thing whose buttons stand at the bottom. */
export const footOfTab = (
  read: AgendaRound | undefined,
  tab: string,
  acts: ItemActs,
  requests: Pick<ItemRequests, 'each' | 'bottom'>,
): 'waits' | 'over' | undefined => {
  if (read === undefined) return undefined;
  const act = acts.several ? acts.each.find(each => itemActTab(read, each) === tab) : undefined;
  if (act !== undefined) return act.state === 'ended' ? 'over' : 'waits';
  const shown = requests.bottom === undefined ? itemPageOf(read)?.tabs.find(each => each.id === tab) : undefined;
  const request = shown?.kind === 'request' ? requests.each.find(each => each.id === shown.request) : undefined;
  return request === undefined ? undefined : request.state === 'open' ? 'waits' : 'over';
};

/** What he pressed on the item itself: by Request, the version of the item's words at the FIRST press on it; and which of them the machine has taken (`yes`: only if its record says yes). */
export interface AnsweredHere {
  readonly pressed: ReadonlyMap<string, string>;
  readonly taken: ReadonlyMap<string, 'yes' | undefined>;
}
export const NOTHING_HERE: AnsweredHere = { pressed: new Map(), taken: new Map() };

/** The answer to a press can take seconds and the words can change meanwhile, so the press is what is noted; a second press on the same one moves nothing. */
export const pressedHere = (before: AnsweredHere, etag: string, request: string): AnsweredHere =>
  before.pressed.has(request) ? before : { ...before, pressed: new Map([...before.pressed, [request, etag]]) };

export const answeredHere = (before: AnsweredHere, request: string, only?: 'yes'): AnsweredHere => ({
  ...before,
  taken: new Map([...before.taken, [request, only]]),
});

/**
 * Whether his press on a Request was the item's Got it too: nothing waits here, the words are still the ones that stood there at the press, and what ended
 * LAST is what he answered here. A ferret that wrote the item again, or another Request that ran out later, leaves the Got it to him.
 */
export const readWithRequest = (
  here: AnsweredHere,
  read: Pick<AgendaRound, 'etag'> | undefined,
  { each, waits }: ItemRequests,
): boolean => {
  if (read === undefined || waits || each.length === 0) return false;
  const mine = (one: ShownRequest): boolean =>
    here.taken.has(one.id) &&
    here.pressed.get(one.id) === read.etag &&
    requestEndedByPerson(one) &&
    (here.taken.get(one.id) === undefined || one.ended?.said === here.taken.get(one.id));
  const last = each.reduce((latest, one) => ((one.ended?.at ?? '') > latest ? (one.ended?.at ?? '') : latest), '');
  return each.every(one => one.ended?.at !== last || mine(one));
};
/** In the short row of tabs: `Push 2 commits to main`, for on one ferret's item every title begins with who asks. */
export const requestTabName = (title: string): string => {
  const deed = title.replace(/^.{1,60}? wants to /u, '');
  return deed === title ? title : `${deed.slice(0, 1).toUpperCase()}${deed.slice(1)}`;
};
