/**
 * ONE FINGER MOVES THE LINES OF A TERMINAL. The emulator (xterm 6) scrolls for a wheel and does nothing for a finger, so on a phone
 * every line above the pane was out of reach.
 *
 * Only a drag that is more down or up than sideways is taken. A tap (it opens the keyboard), a sideways swipe and two fingers belong to
 * whoever had them before, and a long press that became a selection or a menu ends the drag. `web-terminals.css` keeps the browser from
 * claiming the same movement for the page (`touch-action`).
 */
import type { Terminal } from '@xterm/xterm';

/** How far a finger moves before it is a drag and not a tap that slid. */
const TAP_PX = 8;

/** What is read from, and asked of, the emulator. */
export type FingerScrolled = Pick<Terminal, 'rows' | 'scrollLines' | 'buffer' | 'modes'>;

interface Drag {
  readonly x: number;
  readonly y: number;
  /** Where the lines moved so far leave the finger: what is left over is less than one line. */
  readonly spent: number;
  readonly taken: boolean;
}

/** Lets a finger on `pane` scroll `terminal`; the answer ends it. */
export function fingerScroll(pane: HTMLElement, terminal: FingerScrolled): () => void {
  let drag: Drag | undefined;
  let letGo = (): void => {};

  /** `lines` below zero are the older ones, as in xterm. A program that has the whole screen, or the mouse, gets a wheel instead. */
  const move = (lines: number, finger: Touch, screen: Element): void => {
    if (terminal.buffer.active.type === 'normal' && terminal.modes.mouseTrackingMode === 'none') {
      terminal.scrollLines(lines);
      return;
    }
    const wheel = { bubbles: true, cancelable: true, clientX: finger.clientX, clientY: finger.clientY };
    for (let line = 0; line < Math.abs(lines); line += 1)
      screen.dispatchEvent(
        new WheelEvent('wheel', { ...wheel, deltaMode: WheelEvent.DOM_DELTA_LINE, deltaY: Math.sign(lines) }),
      );
  };

  const onMove = (event: TouchEvent): void => {
    const [finger, second] = [event.touches[0], event.touches[1]];
    if (second !== undefined) drag = undefined;
    if (drag === undefined || finger === undefined) return;
    if (!drag.taken) {
      const [across, down] = [Math.abs(finger.clientX - drag.x), Math.abs(finger.clientY - drag.y)];
      if (Math.max(across, down) < TAP_PX) return;
      drag = across >= down ? undefined : { ...drag, taken: true };
      if (drag === undefined) return;
    }
    if (event.cancelable) event.preventDefault();
    const screen = pane.querySelector('.xterm-screen');
    const lineHeight = (screen?.clientHeight ?? 0) / terminal.rows;
    if (screen === null || !(lineHeight > 0)) return;
    const lines = Math.trunc((drag.spent - finger.clientY) / lineHeight);
    if (lines === 0) return;
    drag = { ...drag, spent: drag.spent - lines * lineHeight };
    move(lines, finger, screen);
  };
  const onEnd = (): void => {
    drag = undefined;
    letGo();
  };
  const onStart = (event: TouchEvent): void => {
    onEnd();
    const [finger, second] = [event.touches[0], event.touches[1]];
    if (finger === undefined || second !== undefined) return;
    drag = { x: finger.clientX, y: finger.clientY, spent: finger.clientY, taken: false };
    // A touch belongs to the element it began on, and the emulator replaces a row's letters each time it draws: from then on only that
    // element still hears the finger, the pane does not.
    const touched = event.target ?? pane;
    // Not passive: where the browser knows no `touch-action`, this is what keeps the page still.
    touched.addEventListener('touchmove', onMove as EventListener, { passive: false });
    for (const over of ['touchend', 'touchcancel'] as const) touched.addEventListener(over, onEnd);
    letGo = () => {
      touched.removeEventListener('touchmove', onMove as EventListener);
      for (const over of ['touchend', 'touchcancel'] as const) touched.removeEventListener(over, onEnd);
    };
  };

  pane.addEventListener('touchstart', onStart, { passive: true });
  pane.addEventListener('contextmenu', onEnd);
  return () => {
    onEnd();
    pane.removeEventListener('touchstart', onStart);
    pane.removeEventListener('contextmenu', onEnd);
  };
}
