/**
 * THE SECOND TAP UNDER A CLOSING WINDOW. A person who taps Allow twice (or holds Enter) sends the second press to whatever stands under the
 * window the moment the first answer closes it: Merge, Approve, Allow on a card in a chat, any button of the page. So when the Requests window
 * goes, by a press or by itself, the page takes no tap, and no Enter or Space, for half a second ({@link PAGE_QUIET_MS}). A window that opens
 * again at once is not the page: a press inside it is its own business (its own half second, `popup-guards.ts`).
 *
 * Enter or Space HELD down through that half second keeps repeating after it: those repeats are swallowed too, until the key comes up.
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

const quiet = {
  until: 0,
  timer: undefined as ReturnType<typeof setTimeout> | undefined,
  installed: false,
  held: new Set<string>(),
};

const inWindow = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest('[data-requests-modal]') !== null;

const onTap = (event: Event): void => {
  if (quiet.timer === undefined || inWindow(event.target)) return;
  event.preventDefault();
  event.stopImmediatePropagation();
};

const onKey = (event: Event): void => {
  const key = (event as KeyboardEvent).key;
  if (!KEYS.has(key) || inWindow(event.target)) return;
  if (event.type === 'keyup') {
    // Space clicks on its key-up: during the quiet time that click must not happen.
    if (quiet.timer !== undefined) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    quiet.held.delete(key);
    return;
  }
  // keydown
  if (quiet.timer !== undefined) {
    quiet.held.add(key);
    event.preventDefault();
    event.stopImmediatePropagation();
    return;
  }
  // After the quiet time: a key that went down during it and is still held only repeats.
  if (quiet.held.has(key) && (event as KeyboardEvent).repeat) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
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
  if (quiet.timer !== undefined) clearTimeout(quiet.timer);
  quiet.timer = setTimeout(() => {
    quiet.timer = undefined;
  }, PAGE_QUIET_MS);
}

/** For tests: back to a page that takes everything. */
export function forgetPageQuiet(): void {
  if (quiet.timer !== undefined) clearTimeout(quiet.timer);
  quiet.timer = undefined;
  quiet.held.clear();
}
