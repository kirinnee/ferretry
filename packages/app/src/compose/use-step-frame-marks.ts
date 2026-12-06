/**
 * The two marks a step frame keeps on itself while the page is open (compose/step-page-frame.css reads them):
 *
 *   data-stuck="true"  the actions are pinned to the bottom edge with more of the page below them (a page taller than the
 *                      screen); the actions are the block's last child, so a displaced one is exactly a stuck one.
 *   data-kb="open"     a phone's keyboard covers the lower part of the screen while a text field has focus; `--vvh` is the
 *                      height still visible. iOS Safari ignores `interactive-widget=resizes-content`, so the frame sizes
 *                      itself (design s02 §2.3), top-aligns, and rests the actions right on top of the keyboard.
 *
 * A third mark keeps the heading still: `data-pinned` + `--spf-top` on the stage. The block is centred while the page loads, but
 * once the person acts (a press, a key) its top is held where it is, so a page that changes height in place (a sign-in card
 * replacing a picture, a pasted link showing a result) does not slide the heading. It lets go when the page changes (a new
 * `resetKey`), the window is resized, or the block would no longer fit under its top.
 *
 * All are written straight onto the elements (no state): a scroll or a keyboard frame never re-renders the page.
 */

import { type RefObject, useEffect } from 'react';

/** The keyboard counts as open when the visible height is under this share of the layout viewport. */
const KEYBOARD_SHARE = 0.8;

/** A press holds the block's top only when the block has been the same height this long: a page still loading is not held. */
const SETTLED_MS = 400;

const NOT_TEXT = new Set(['button', 'checkbox', 'radio', 'range', 'submit', 'reset', 'image', 'file', 'color']);

/** A field the keyboard types into. */
function isTextField(element: Element | null): boolean {
  if (!(element instanceof HTMLElement)) return false;
  if (element.isContentEditable || element.tagName === 'TEXTAREA') return true;
  return element.tagName === 'INPUT' && !NOT_TEXT.has((element as HTMLInputElement).type);
}

/** Is the keyboard up, by the design's rule: a coarse pointer, a text field with focus, the visible height under 80%. */
function keyboardIsOpen(frame: HTMLElement): boolean {
  const viewport = window.visualViewport;
  if (viewport === null || viewport === undefined) return false;
  if (!window.matchMedia('(pointer: coarse)').matches) return false;
  const active = document.activeElement;
  return (
    active !== null &&
    frame.contains(active) &&
    isTextField(active) &&
    viewport.height < KEYBOARD_SHARE * window.innerHeight
  );
}

/** Keeps `data-stuck` on the footer and `data-kb` / `--vvh` on the frame current. */
export function useStepFrameMarks(
  frame: RefObject<HTMLElement | null>,
  page: RefObject<HTMLElement | null>,
  footer: RefObject<HTMLElement | null>,
  stage: RefObject<HTMLElement | null>,
  resetKey: string,
): void {
  useEffect(() => {
    const root = frame.current;
    const block = page.current;
    const actions = footer.current;
    const room = stage.current;
    if (root === null || block === null || actions === null || room === null) return undefined;
    // The held top belongs to ONE page: a new page (the key changed) starts centred again, since this effect's cleanup lets go.
    room.dataset.page = resetKey;
    let frameId = 0;
    let open = false;
    const unpin = (): void => {
      delete room.dataset.pinned;
      room.style.removeProperty('--spf-top');
    };
    // Read after the first paint (see `start` below): a layout read in the effect body forces layout before the page has drawn.
    let height = 0;
    let changedAt = performance.now();
    const pin = (): void => {
      if (open || room.dataset.pinned !== undefined || performance.now() - changedAt < SETTLED_MS) return;
      const top = block.getBoundingClientRect().top - room.getBoundingClientRect().top;
      room.style.setProperty('--spf-top', `${Math.max(0, top)}px`);
      room.dataset.pinned = '';
    };
    const apply = (): void => {
      frameId = 0;
      if (block.offsetHeight !== height) {
        height = block.offsetHeight;
        changedAt = performance.now();
      }
      const wasOpen = open;
      open = keyboardIsOpen(root);
      if (open) {
        root.dataset.kb = 'open';
        root.style.setProperty('--vvh', `${window.visualViewport?.height ?? 0}px`);
      } else {
        delete root.dataset.kb;
        root.style.removeProperty('--vvh');
      }
      if (open && !wasOpen) {
        // The focused field to the middle of what is still visible, once the frame has its new height.
        requestAnimationFrame(() => {
          const active = document.activeElement;
          if (active !== null && root.contains(active)) active.scrollIntoView({ block: 'center' });
        });
      }
      // A held top that no longer leaves room under the block is let go: the page is then centred (and scrolls) as any long page.
      if (room.dataset.pinned !== undefined) {
        const need = block.offsetHeight + Number.parseFloat(room.style.getPropertyValue('--spf-top')) + 24;
        if (need > room.clientHeight + 0.5) unpin();
      }
      // The footer is the block's last child: its natural slot ends where the block ends; anything above that is the pin.
      const displaced = block.getBoundingClientRect().bottom - actions.getBoundingClientRect().bottom > 1;
      if (displaced) actions.dataset.stuck = 'true';
      else delete actions.dataset.stuck;
    };
    const schedule = (): void => {
      if (frameId === 0) frameId = requestAnimationFrame(apply);
    };
    const unpinAndSchedule = (): void => {
      unpin();
      schedule();
    };
    const viewport = window.visualViewport;
    viewport?.addEventListener('resize', schedule);
    window.addEventListener('resize', unpinAndSchedule);
    root.addEventListener('pointerdown', pin, { capture: true });
    root.addEventListener('keydown', pin, { capture: true });
    window.addEventListener('scroll', schedule, { capture: true, passive: true });
    root.addEventListener('focusin', schedule);
    root.addEventListener('focusout', schedule);
    const observer = new ResizeObserver(schedule);
    // The first measurement waits for the page's first paint (a frame, then the task after it), so the marks never sit between a
    // cover's timers and the page's first draw on a slow device.
    let started = 0;
    let startTimer = 0;
    started = requestAnimationFrame(() => {
      started = 0;
      startTimer = window.setTimeout(() => {
        startTimer = 0;
        height = block.offsetHeight;
        changedAt = performance.now();
        observer.observe(block);
        schedule();
      }, 0);
    });
    return () => {
      if (started !== 0) cancelAnimationFrame(started);
      if (startTimer !== 0) window.clearTimeout(startTimer);
      if (frameId !== 0) cancelAnimationFrame(frameId);
      observer.disconnect();
      viewport?.removeEventListener('resize', schedule);
      window.removeEventListener('resize', unpinAndSchedule);
      root.removeEventListener('pointerdown', pin, { capture: true });
      root.removeEventListener('keydown', pin, { capture: true });
      unpin();
      window.removeEventListener('scroll', schedule, { capture: true });
      root.removeEventListener('focusin', schedule);
      root.removeEventListener('focusout', schedule);
      delete root.dataset.kb;
      root.style.removeProperty('--vvh');
    };
  }, [frame, page, footer, stage, resetKey]);
}
