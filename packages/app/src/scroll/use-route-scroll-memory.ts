/**
 * EVERY PAGE RETURNS WHERE IT WAS LEFT — Settings, Insights, the sessions list, Continue — without any
 * page knowing about it.
 *
 * The shell owns the region every page renders into, so it hears every scroll inside it (a scroll does
 * not bubble, but it is captured). Each scroller is filed under the history entry on screen and its
 * path from the region, in `ScrollMemory`. When an entry is shown again — Back, Forward, a reload — the
 * saved offsets are put back, and because a page usually builds its content after it mounts (a list
 * that is read, a section that lays out late) a restore waits for the content to grow tall enough,
 * then clamps once it stops. The reader always wins: any scroll input of theirs ends the restore.
 *
 * THE BOX AROUND THE REGION IS REMEMBERED TOO. Most pages do not scroll a box of their own: the shell's main area scrolls them, and it
 * stands AROUND the region, so nothing inside the region hears it. It is heard by itself and filed as {@link AROUND}, with the lines the
 * reader had before them once it has come to rest: a page with charts above the reader has another height until they are drawn again,
 * so as long as it is held, the line that was read is put back where it stood (`page-lines.ts`). NOTHING IS NOTED OF THAT BOX WHILE IT IS
 * PUT BACK: a page opened anew is often built twice, and the second time must find the reader's place, not a step on the way to it.
 *
 * A LANDED OFFSET IS HELD UNTIL THE PAGE GOES QUIET. Content tall enough to hold the offset is not
 * content that has finished arriving: a section above it can still grow, and the browser's scroll
 * anchoring then moves the scroller by that much to keep the half-built view still — measured on the
 * phone's Settings, a reload landed 95px off the offset it had saved. So each restored scroller opts out
 * of anchoring until the region has been quiet for {@link SCROLL_RESTORE_QUIET_MS}, and the saved
 * offset, which was taken over the finished page, is what the reader sees once it is finished again.
 *
 * The chat transcript is NOT restored here: it has its own follow model (`useStickToBottom`) and a
 * position per session rather than per entry, so this hook ignores it, and anything else marked
 * `data-scroll-memory="off"`.
 */

import { type RefObject, useEffect, useLayoutEffect, useRef } from 'react';
import { linesInView, offTheLine } from './page-lines.ts';
import { AROUND, elementAtPath, elementPath, isLine, restorableTop, type ScrollMemory } from './scroll-memory.ts';

/** How long a restore keeps waiting for content to arrive before it settles for the nearest offset. */
const SCROLL_RESTORE_PATIENCE_MS = 4_000;

/** The same for the box around: a long text over a slow line. The reader's first touch ends it. */
const AROUND_PATIENCE_MS = 10_000;

/** How long the box around must stand before the lines in view are noted. */
const LINES_REST_MS = 150;

/** How long the region must go without a change before a landed offset stops being held. */
const SCROLL_RESTORE_QUIET_MS = 500;

/** Scrollers this hook leaves alone: the chat's own follow model, and anything that opts out. */
const SCROLL_MEMORY_IGNORED = '.fy-transcript, [data-scroll-memory="off"]';

/** The shell's main area, which scrolls every page that has no scroller of its own. */
const MAIN_AREA = '.fy-main';

const READER_INPUT = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

export function useRouteScrollMemory(
  regionRef: RefObject<HTMLElement | null>,
  entryKey: string,
  memory: ScrollMemory,
): void {
  const keyRef = useRef(entryKey);
  keyRef.current = entryKey;
  /** The box around is being put back: its scrolls are not the reader's. */
  const putting = useRef(false);

  // ---- REMEMBER: every scroll inside the region and of the box around it, once per frame per scroller ----------------------
  useEffect(() => {
    const region = regionRef.current;
    if (region === null) return;
    const around = region.closest(MAIN_AREA);
    // The offset is read when the scroll is heard: by the next frame the same box may hold the next page.
    const queued = new Map<Element, { readonly key: string; readonly top: number }>();
    let frame: number | null = null;
    let rest: ReturnType<typeof setTimeout> | undefined;
    const flush = (): void => {
      frame = null;
      for (const [element, { key, top }] of queued) {
        const path = element === around ? null : elementPath(region, element);
        if (element === around) memory.rememberAround(key, { [AROUND]: top });
        else if (path !== null) memory.rememberPage(key, path, top);
      }
      queued.clear();
    };
    const onScroll = (event: Event): void => {
      const target = event.target;
      if (!(target instanceof Element) || target.closest(SCROLL_MEMORY_IGNORED) !== null) return;
      // The next page already scrolls the box of the one before: that one's place is written first.
      if (queued.has(target) && queued.get(target)?.key !== keyRef.current) flush();
      queued.set(target, { key: keyRef.current, top: target.scrollTop });
      frame ??= requestAnimationFrame(flush);
    };
    const onAround = (event: Event): void => {
      if (around === null || event.target !== around || putting.current) return;
      onScroll(event);
      clearTimeout(rest);
      const key = keyRef.current;
      rest = setTimeout(() => {
        if (key === keyRef.current) memory.rememberAround(key, linesInView(region, around));
      }, LINES_REST_MS);
    };
    region.addEventListener('scroll', onScroll, { capture: true, passive: true });
    around?.addEventListener('scroll', onAround, { passive: true });
    return () => {
      region.removeEventListener('scroll', onScroll, { capture: true });
      around?.removeEventListener('scroll', onAround);
      clearTimeout(rest);
      if (frame !== null) cancelAnimationFrame(frame);
      flush();
    };
  }, [memory, regionRef]);

  // ---- RESTORE: the entry on screen, as soon as its content can hold the offset --------------------
  // A layout effect, so a page whose content is already there is put back before it is ever painted at
  // the top.
  useLayoutEffect(() => {
    const region = regionRef.current;
    const saved = memory.arrive(entryKey);
    if (region === null || saved === null) return;
    const around = region.closest<HTMLElement>(MAIN_AREA);
    /** Where the reader's hand is heard: the scroll bar of the box around belongs to that box, not to the region. */
    const hand = around ?? region;
    const pending = new Map(Object.entries(saved).filter(([path]) => !isLine(path)));
    /** Each landed scroller, with the anchoring it had before the restore opted it out. */
    const held = new Map<HTMLElement, string>();
    let quiet: ReturnType<typeof setTimeout> | null = null;
    const landed = (path: string, element: Element): void => {
      pending.delete(path);
      if (!(element instanceof HTMLElement) || held.has(element)) return;
      held.set(element, element.style.overflowAnchor);
      element.style.overflowAnchor = 'none';
    };
    putting.current = pending.has(AROUND);
    const attempt = (final: boolean): void => {
      // The line that was read says it best, now and after each thing that arrives above it; the offset is for a page without one.
      const off = around === null ? undefined : offTheLine(region, around, saved);
      if (around !== null && off !== undefined) {
        if (Math.abs(off) >= 1) around.scrollTop += off;
        landed(AROUND, around);
      }
      for (const [path, top] of pending) {
        const element = path === AROUND ? around : elementAtPath(region, path);
        if (element === null) continue;
        const target = restorableTop(top, element, final);
        if (target === undefined) continue;
        element.scrollTop = target;
        landed(path, element);
      }
      if (final) stop();
      else if (pending.size === 0) {
        if (quiet !== null) clearTimeout(quiet);
        quiet = setTimeout(rested, SCROLL_RESTORE_QUIET_MS);
      }
    };
    const observer = new MutationObserver(() => attempt(false));
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => attempt(false));
    const deadline = setTimeout(
      () => attempt(true),
      pending.has(AROUND) ? AROUND_PATIENCE_MS : SCROLL_RESTORE_PATIENCE_MS,
    );
    /** It stands: the place as it is now, for the page may have another height than when it was left. */
    const rested = (): void => {
      stop();
      if (around !== null && held.has(around))
        memory.rememberAround(entryKey, { [AROUND]: around.scrollTop, ...linesInView(region, around) });
    };
    const byReader = (): void => stop();
    let stopped = false;
    function stop(): void {
      if (stopped) return;
      stopped = true;
      putting.current = false;
      observer.disconnect();
      resize?.disconnect();
      clearTimeout(deadline);
      if (quiet !== null) clearTimeout(quiet);
      for (const [element, anchoring] of held) element.style.overflowAnchor = anchoring;
      for (const type of READER_INPUT) hand.removeEventListener(type, byReader, { capture: true });
    }
    observer.observe(region, { childList: true, subtree: true, characterData: true });
    resize?.observe(region);
    for (const type of READER_INPUT) hand.addEventListener(type, byReader, { capture: true, passive: true });
    attempt(false);
    return stop;
  }, [entryKey, memory, regionRef]);
}
