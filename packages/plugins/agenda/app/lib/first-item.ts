/**
 * THE ITEM A FERRET'S PAGE OPENS BY ITSELF (Kirin, 2026-12-28: opening a ferret with an agenda shows its first item, so a person looks at what is
 * asked of them before going back to the chat). Pure: which item is first, and whether it may open now. The hook that watches the page and
 * navigates is `hooks/use-first-item.ts`.
 *
 * FIRST is what the list draws first: the questions, then the Got its, in each the urgent ones first and then the one that waited longest. The
 * list (`features/agenda/agenda-drawer.tsx`) takes its order from here, so the list and the first item can never disagree.
 */

import type { AskRow } from '../../contract/index.ts';
import { type AskGroup, questionsFirst } from './group-asks.ts';

/** The questions, then the Got its; inside each urgent first, then the one that waits longest: what a person reads first is what has waited for them most. */
export const oldestFirst = (rows: readonly AskRow[]): readonly AskRow[] =>
  questionsFirst([...rows].sort((a, b) => b.urgency - a.urgency || Date.parse(a.at) - Date.parse(b.at)));

/** The first item that needs the person (the "Needs you" group, in the list's order), or nothing. */
export const firstItem = (groups: readonly AskGroup[]): AskRow | undefined =>
  oldestFirst(groups.find(group => group.id === 'needs-you')?.rows ?? [])[0];

/** What the page knows when it asks whether it may open the first item now. */
export interface OpeningNow {
  /** This opening of the ferret has already had its word (it opened, or it was shown the chat for good). */
  readonly done: boolean;
  /** The list is the machine's own answer now: not one this device only held, not a failed read, and read at all. */
  readonly settled: boolean;
  /** The address names nothing but the ferret's own page. */
  readonly bare: boolean;
  /** A call or a dictation runs. */
  readonly busy: boolean;
  /** Something was pressed, typed or scrolled since this ferret's page opened. */
  readonly touched: boolean;
  /** The caret stands in a box. */
  readonly editing: boolean;
  /** The page is out of sight. */
  readonly hidden: boolean;
  /** The first item that needs the person, in the real list. */
  readonly item: AskRow | undefined;
  /** How long this page has been in sight, in milliseconds. */
  readonly waitedMs: number;
}

/** The longest the page waits for the machine's own list: later, the person is reading, and the page would jump away under them. */
export const WAIT_FOR_LIST_MS = 3_000;

/**
 * `open`: open `item` now. `wait`: not yet (the list is not the real one, or the page is out of sight); ask again when something changes.
 * `chat`: never for this opening of the ferret: the person acted first, the address names something, a call runs, or nothing needs them.
 */
export const askMayOpen = (now: OpeningNow): 'open' | 'wait' | 'chat' => {
  if (now.done || now.touched || now.editing || !now.bare || now.busy || now.waitedMs > WAIT_FOR_LIST_MS) return 'chat';
  if (!now.settled || now.hidden) return 'wait';
  return now.item === undefined ? 'chat' : 'open';
};

/**
 * WHICH FERRETS HAVE HAD THEIR WORD in this opening of them. The panel's own memory is not enough: when the chat's page is taken down while the item stands
 * over it and drawn anew on Back, the panel is new, and the item would open again (the person would never reach the chat). A page that goes away says
 * so (`leaving`); one that comes for the same ferret within a moment (`arriving`) is the same opening. Only a ferret left for longer is forgotten.
 */
export const LEAVING_MS = 1_500;
const spoken = new Set<string>();
const leaving = new Map<string, ReturnType<typeof setTimeout>>();
export const markSpoken = (ferret: string): void => void spoken.add(ferret);
export const arriving = (ferret: string): boolean => {
  const timer = leaving.get(ferret);
  if (timer !== undefined) clearTimeout(timer);
  leaving.delete(ferret);
  return spoken.has(ferret);
};
/**
 * The ferret's page went. It is only LEFT when its address is no longer anywhere of this ferret (`stillHere`): an item that stands over the chat
 * for ten seconds, with the chat's page taken down under it, is still this opening, and Back to the chat must stay the chat. While it is here the
 * question is asked again after each moment.
 */
export const leavingFor = (ferret: string, stillHere: () => boolean = () => false): void => {
  const check = (): void => {
    leaving.delete(ferret);
    if (stillHere()) {
      leaving.set(ferret, setTimeout(check, LEAVING_MS));
      return;
    }
    spoken.delete(ferret);
  };
  leaving.set(ferret, setTimeout(check, LEAVING_MS));
};
/** For a test's own clean-up: nobody has had a word, nobody is leaving. */
export const resetSpoken = (): void => {
  for (const timer of leaving.values()) clearTimeout(timer);
  leaving.clear();
  spoken.clear();
};

/** The items that stood open by themselves, for their own page: the page takes its focus on the sheet, and a Got it is not "seen" by the opening alone. */
const byItself = new Set<string>();
export const markOpenedByItself = (id: string): void => void byItself.add(id);
export const openedByItself = (id: string): boolean => byItself.has(id);
export const forgetOpenedByItself = (id: string): void => void byItself.delete(id);
