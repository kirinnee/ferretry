/**
 * The marks a step frame keeps on itself while the page is open (compose/step-page-frame.css reads them):
 *
 *   data-stuck="true"  the actions are pinned to the bottom edge AND something of the page is really hidden behind them (the body
 *                      reaches under the foot, a page taller than the screen). The actions are the block's last child, so a displaced one
 *                      is a pinned one; pinned with nothing of the body behind it (only the foot's own empty room) is not stuck, so a page
 *                      that fits keeps its painting under the foot.
 *   data-kb="open"     a phone's keyboard covers the lower part of the screen while a text field has focus; `--vvh` is the
 *                      height still visible. iOS Safari ignores `interactive-widget=resizes-content`, so the frame sizes
 *                      itself (design s02 §2.3), top-aligns, and rests the actions right on top of the keyboard.
 *
 * Both are written straight onto the elements (no state): a scroll or a keyboard frame never re-renders the page.
 */

import { type RefObject, useEffect } from 'react';

/** The keyboard counts as open when the visible height is under this share of the layout viewport. */
const KEYBOARD_SHARE = 0.8;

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
): void {
  useEffect(() => {
    const root = frame.current;
    const block = page.current;
    const actions = footer.current;
    if (root === null || block === null || actions === null) return undefined;
    let frameId = 0;
    let open = false;
    const apply = (): void => {
      frameId = 0;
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
      // The footer is the block's last child: its natural slot ends where the block ends; anything above that is the pin.
      const foot = actions.getBoundingClientRect();
      const displaced = block.getBoundingClientRect().bottom - foot.bottom > 1;
      // ... and it is "stuck" only while the body (or the note above Next) really reaches under it.
      const body = block.querySelector('.fy-spf__main');
      const hidden = body !== null && body.getBoundingClientRect().bottom > foot.top + 1;
      if (displaced && hidden) actions.dataset.stuck = 'true';
      else delete actions.dataset.stuck;
    };
    const schedule = (): void => {
      if (frameId === 0) frameId = requestAnimationFrame(apply);
    };
    const viewport = window.visualViewport;
    viewport?.addEventListener('resize', schedule);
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
      window.removeEventListener('scroll', schedule, { capture: true });
      root.removeEventListener('focusin', schedule);
      root.removeEventListener('focusout', schedule);
      delete root.dataset.kb;
      root.style.removeProperty('--vvh');
    };
  }, [frame, page, footer]);
}
