/**
 * AN ITEM THAT COMES WHILE THE PERSON SITS IN THE FERRET'S CHAT opens too (the owner, 2026-12-28: "if there's an agenda, it should auto open"),
 * once, and never over somebody who does something there. Pure: may it stand up now. The hook that watches is `hooks/use-item-comes.ts`; what
 * waits already when the ferret is opened is `lib/first-item.ts`.
 */

/** So long nothing was touched before an item stands up: whoever types, scrolls or presses is busy. */
export const QUIET_MS = 5_000;
/** The longest it waits for that quiet. Later it would come out of nowhere: the number says it. */
export const GIVE_UP_MS = 30_000;

export interface ComingNow {
  /** The page is out of sight: nothing is decided until it is back. */
  readonly hidden: boolean;
  /** The address names nothing but the ferret's own page (another item over it is not). */
  readonly bare: boolean;
  /** A call or a dictation runs. */
  readonly busy: boolean;
  /** Words or files wait in the message box, or the caret stands in a field that is not the message box (a terminal, a search). */
  readonly writing: boolean;
  /** The person scrolled up to read, or has marked words. */
  readonly reading: boolean;
  /** A window, a menu or a list is open. */
  readonly window: boolean;
  /** Since the last touch, key or wheel, in milliseconds. */
  readonly quietMs: number;
  /** Since the item came, or since the page is back in sight, in milliseconds. */
  readonly sinceMs: number;
}

/** `open`: now. `wait`: ask again. `number`: never for this item, the number beside the message box says that it is there. */
export const mayStandUp = (now: ComingNow): 'open' | 'wait' | 'number' => {
  if (now.hidden) return 'wait';
  if (!now.bare || now.busy || now.writing || now.reading || now.window) return 'number';
  if (now.quietMs >= QUIET_MS) return 'open';
  return now.sinceMs >= GIVE_UP_MS ? 'number' : 'wait';
};
