/**
 * THE SECOND TAP UNDER A CLOSING WINDOW. A person who taps Allow twice (or holds Enter) sends the second press to whatever stands under the
 * window the moment the first answer closes it: Merge, Approve, Allow on a card in a chat, any button of the page. So when the Requests window
 * goes, by a press or by itself, the page takes no new tap, and no Enter or Space, for half a second ({@link PAGE_QUIET_MS}). A window that
 * opens again at once is not the page: a press inside it is its own business (its own half second, `popup-guards.ts`).
 *
 * ONLY A NEW PRESS IS STOPPED, never the end of one the page already had: the window is not modal and the page behind it is in use (a button held
 * to talk, a card or a panel edge being dragged). A letting go (and the click after it) is stopped only when its pressing down was stopped too,
 * by pointer; a key coming up only when its going down was stopped. One whose down the page heard goes through.
 *
 * Enter or Space HELD down through the half second keeps repeating after it: those repeats are swallowed too, until the key comes up.
 * SPACE IN A FIELD THAT TAKES TEXT is a letter, not a press: it goes through (Enter there stays stopped, it could send the message).
 *
 * The quiet time is a span of the page's own clock (`from` to `until`), never a timer that must fire to end it: a window that closes while the
 * clock is replaced (a test) cannot leave the page deaf, and a clock that went back before `from` is a new clock: the page takes everything.
 */

/** How long after the window went the page takes no new press. */
export const PAGE_QUIET_MS = 500;

const DOWNS = new Set(['pointerdown', 'mousedown', 'touchstart']);
const UPS = new Set(['pointerup', 'pointercancel', 'mouseup', 'touchend', 'touchcancel']);
const TAPS = [...DOWNS, ...UPS, 'click', 'dblclick'] as const;
const KEYS = new Set(['Enter', ' ', 'Spacebar']);

const quiet = {
  from: 0,
  until: 0,
  installed: false,
  /** Keys whose going down was stopped. */
  heldKeys: new Set<string>(),
  /** Pointers whose pressing down was stopped (by pointerId). */
  stoppedPointers: new Set<number>(),
  /** The latest press began while the page was quiet and was stopped: what follows it (mouse and touch events, the click) is stopped too. */
  pressStopped: false,
  /** When the first letting go of that stopped press was stopped (0: not yet). Its click comes at once or not at all: a click later is another press. */
  upAt: 0,
};

/** How long after its letting go a stopped press may still be followed by its click. */
const CLICK_AFTER_UP_MS = 300;

const isQuiet = (): boolean => {
  const now = performance.now();
  return now >= quiet.from && now < quiet.until;
};

const inWindow = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest('[data-requests-modal], [data-requests-answers]') !== null;

/** Inputs where Space is a press (a box to tick, a button) and not a letter. */
const NOT_TEXT = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'image', 'range', 'color']);
export const takesText = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLInputElement && !NOT_TEXT.has(target.type)));

const stop = (event: Event): void => {
  event.preventDefault();
  event.stopImmediatePropagation();
};

const onTap = (event: Event): void => {
  if (inWindow(event.target)) return;
  const pointerId = (event as PointerEvent).pointerId;
  const byPointer = event.type.startsWith('pointer') && typeof pointerId === 'number';
  if (DOWNS.has(event.type)) {
    if (!isQuiet()) {
      // ONLY a pointer pressing down that passes starts a new press. The mouse events a browser makes up after a stopped finger arrive
      // later (maybe after the half second) and must not undo what its own pointerdown said.
      if (event.type === 'pointerdown') {
        if (byPointer) quiet.stoppedPointers.delete(pointerId);
        quiet.pressStopped = false;
        quiet.upAt = 0;
        return;
      }
      // A made-up mouse or touch event right after a stopped press is part of that press.
      if (quiet.pressStopped && followsStoppedPress()) stop(event);
      return;
    }
    if (byPointer) quiet.stoppedPointers.add(pointerId);
    quiet.pressStopped = true;
    quiet.upAt = 0;
    stop(event);
    return;
  }
  // A letting go, or the click after it: stopped only when the pressing down was.
  const stopped = byPointer ? quiet.stoppedPointers.has(pointerId) : quiet.pressStopped && followsStoppedPress();
  if (!stopped) return;
  if (UPS.has(event.type)) {
    if (byPointer) quiet.stoppedPointers.delete(pointerId);
    if (quiet.upAt === 0) quiet.upAt = performance.now();
  }
  if (event.type === 'click') {
    quiet.pressStopped = false;
    quiet.upAt = 0;
  }
  stop(event);
};

/** The made-up mouse events and the click of a stopped press come right after its letting go; a click long after it (Enter, a screen reader) is a new one. */
const followsStoppedPress = (): boolean => quiet.upAt === 0 || performance.now() - quiet.upAt < CLICK_AFTER_UP_MS;

const onKey = (event: Event): void => {
  const key = (event as KeyboardEvent).key;
  if (!KEYS.has(key) || inWindow(event.target)) return;
  if (key !== 'Enter' && takesText(event.target)) return;
  if (event.type === 'keyup') {
    // Space clicks on its key-up: only a key whose going down was stopped is stopped coming up.
    if (quiet.heldKeys.delete(key)) stop(event);
    return;
  }
  if (isQuiet()) {
    quiet.heldKeys.add(key);
    stop(event);
    return;
  }
  // After the quiet time: a key that went down during it and is still held only repeats.
  if (quiet.heldKeys.has(key) && (event as KeyboardEvent).repeat) stop(event);
};

function install(): void {
  if (quiet.installed) return;
  quiet.installed = true;
  // Not passive: a touch event can only be stopped by one that says it may be.
  for (const type of TAPS) document.addEventListener(type, onTap, { capture: true, passive: false });
  for (const type of ['keydown', 'keyup'] as const) document.addEventListener(type, onKey, true);
}

/** The Requests window has just gone: the page under it takes no new press for {@link PAGE_QUIET_MS}. Called again, the half second starts anew. */
export function quietThePage(): void {
  install();
  quiet.from = performance.now();
  quiet.until = quiet.from + PAGE_QUIET_MS;
}

/** For tests: back to a page that takes everything. */
export function forgetPageQuiet(): void {
  quiet.from = 0;
  quiet.until = 0;
  quiet.heldKeys.clear();
  quiet.stoppedPointers.clear();
  quiet.pressStopped = false;
  quiet.upAt = 0;
}
