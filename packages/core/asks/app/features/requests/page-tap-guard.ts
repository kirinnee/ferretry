/**
 * THE SECOND TAP UNDER A CLOSING WINDOW. A person who taps Allow twice (or holds Enter) sends the second press to whatever stands under the
 * window the moment the first answer closes it: Merge, Approve, Allow on a card in a chat, any button of the page. So when the Requests window
 * goes, by a press or by itself, the page takes no tap, and no Enter or Space, for half a second ({@link PAGE_QUIET_MS}). A window that opens
 * again at once is not the page: a press inside it is its own business (its own half second, `popup-guards.ts`).
 *
 * Enter or Space HELD down through that half second keeps repeating after it: those repeats are swallowed too, until the key comes up.
 *
 * The quiet time is a span of the page's own clock (`from` to `until`), never a timer that must fire to end it: a window that closes while the
 * clock is replaced (a test) cannot leave the page deaf, and a clock that went back before `from` is a new clock: the page takes everything.
 */

/** How long after the window went the page takes nothing. */
export const PAGE_QUIET_MS = 500;

const TAPS = [
  'pointerdown',
  'pointerup',
  'mousedown',
  'mouseup',
  'click',
  'dblclick',
  'touchstart',
  'touchend',
] as const;
const KEYS = new Set(['Enter', ' ', 'Spacebar']);

const quiet = { from: 0, until: 0, installed: false, held: new Set<string>() };

const isQuiet = (): boolean => {
  const now = performance.now();
  return now >= quiet.from && now < quiet.until;
};

const inWindow = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest('[data-requests-modal]') !== null;

const stop = (event: Event): void => {
  event.preventDefault();
  event.stopImmediatePropagation();
};

const onTap = (event: Event): void => {
  if (isQuiet() && !inWindow(event.target)) stop(event);
};

const onKey = (event: Event): void => {
  const key = (event as KeyboardEvent).key;
  if (!KEYS.has(key) || inWindow(event.target)) return;
  if (event.type === 'keyup') {
    // Space clicks on its key-up: during the quiet time that click must not happen.
    if (isQuiet()) stop(event);
    quiet.held.delete(key);
    return;
  }
  if (isQuiet()) {
    quiet.held.add(key);
    stop(event);
    return;
  }
  // After the quiet time: a key that went down during it and is still held only repeats.
  if (quiet.held.has(key) && (event as KeyboardEvent).repeat) stop(event);
};

function install(): void {
  if (quiet.installed) return;
  quiet.installed = true;
  for (const type of TAPS) document.addEventListener(type, onTap, true);
  for (const type of ['keydown', 'keyup'] as const) document.addEventListener(type, onKey, true);
}

/** The Requests window has just gone: the page under it takes nothing for {@link PAGE_QUIET_MS}. Called again, the half second starts anew. */
export function quietThePage(): void {
  install();
  quiet.from = performance.now();
  quiet.until = quiet.from + PAGE_QUIET_MS;
}

/** For tests: back to a page that takes everything. */
export function forgetPageQuiet(): void {
  quiet.from = 0;
  quiet.until = 0;
  quiet.held.clear();
}
