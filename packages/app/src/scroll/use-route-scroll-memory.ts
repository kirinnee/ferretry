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
 * stands AROUND the region, so nothing inside the region hears it. It is heard by itself (`around-place.ts`) and filed as {@link AROUND},
 * with the lines the reader had before them: a page with charts above the reader has another height until they are drawn again, so as
 * long as it is held, the line that was read is put back where it stood (`page-lines.ts`). NOTHING IS NOTED OF THAT BOX WHILE IT IS PUT
 * BACK: a page opened anew is often built twice, and the second time must find the reader's place, not a step on the way to it. Nor when
 * the page never grew tall enough and the nearest offset had to do: the place that was kept stays kept until the reader moves.
 *
 * A LANDED OFFSET IS HELD UNTIL THE PAGE GOES QUIET. Content tall enough to hold the offset is not
 * content that has finished arriving: a section above it can still grow, and the browser's scroll
 * anchoring then moves the scroller by that much to keep the half-built view still — measured on the
 * phone's Settings, a reload landed 95px off the offset it had saved. So each restored scroller opts out
 * of anchoring until the region has been quiet for {@link SCROLL_RESTORE_QUIET_MS}, and the saved
 * offset, which was taken over the finished page, is what the reader sees once it is finished again.
 *
 * QUIET IS NOT DONE while the line stands and the box does not stand where it stood with that line: something above it is not there yet. A
 * chart that came later than the quiet pushed the line down by its whole height, and the browser's anchoring does not help there, for it
 * holds what begins at the top edge, over the chart. So the line stays held, to the end of the patience or the reader's first touch.
 *
 * The chat transcript is NOT restored here: it has its own follow model (`useStickToBottom`) and a
 * position per session rather than per entry, so this hook ignores it, and anything else marked
 * `data-scroll-memory="off"`.
 */

import { type RefObject, useEffect, useLayoutEffect, useRef } from 'react';
import { AroundPlace } from './around-place.ts';
import { watchGrowth } from './page-growth.ts';
import { offTheLine } from './page-lines.ts';
import { AROUND, elementAtPath, elementPath, isLine, restorableTop, type ScrollMemory } from './scroll-memory.ts';

/** How long a restore keeps waiting for content to arrive before it settles for the nearest offset. */
const SCROLL_RESTORE_PATIENCE_MS = 4_000;

/** The same for the box around: a long text over a slow line. The reader's first touch ends it. */
const AROUND_PATIENCE_MS = 10_000;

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
  const place = useRef<AroundPlace | null>(null);

  // ---- REMEMBER: every scroll inside the region, once per frame per scroller; the box around it once it rests --------------
  useEffect(() => {
    const region = regionRef.current;
    if (region === null) return;
    const around = region.closest<HTMLElement>(MAIN_AREA);
    if (around !== null)
      place.current = new AroundPlace({
        region,
        around,
        memory,
        entry: () => keyRef.current,
        putting: () => putting.current,
      });
    // The offset is read when the scroll is heard: by the next frame the same box may hold the next page.
    const queued = new Map<Element, { readonly key: string; readonly top: number }>();
    let frame: number | null = null;
    const flush = (): void => {
      frame = null;
      for (const [element, { key, top }] of queued) {
        const path = elementPath(region, element);
        if (path !== null) memory.rememberPage(key, path, top);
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
    region.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => {
      place.current?.stop();
      place.current = null;
      region.removeEventListener('scroll', onScroll, { capture: true });
      if (frame !== null) cancelAnimationFrame(frame);
      flush();
    };
  }, [memory, regionRef]);

  // ---- RESTORE: the entry on screen, as soon as its content can hold the offset --------------------
  // A layout effect, so a page whose content is already there is put back before it is ever painted at
  // the top.
  useLayoutEffect(() => {
    const region = regionRef.current;
    place.current?.leave();
    const saved = memory.arrive(entryKey);
    if (region === null || saved === null) return;
    const around = region.closest<HTMLElement>(MAIN_AREA);
    /** Where the reader's hand is heard: the scroll bar of the box around belongs to that box, not to the region. */
    const hand = around ?? region;
    const pending = new Map(Object.entries(saved).filter(([path]) => !isLine(path)));
    /** Each landed scroller, with the anchoring it had before the restore opted it out. */
    const held = new Map<HTMLElement, string>();
    let quiet: ReturnType<typeof setTimeout> | null = null;
    const hold = (element: Element): void => {
      if (!(element instanceof HTMLElement) || held.has(element)) return;
      held.set(element, element.style.overflowAnchor);
      element.style.overflowAnchor = 'none';
    };
    putting.current = pending.has(AROUND);
    /**
     * The line that was read is put where it stood, as near as the page reaches: while the text under it is missing, the box stops at its
     * end, and the line has not landed. `false` where no line is there, and the offset has to do.
     */
    const toTheLine = (): boolean => {
      const off = around === null ? undefined : offTheLine(region, around, saved);
      if (around === null || off === undefined) return false;
      hold(around);
      if (Math.abs(off) >= 1) around.scrollTop += off;
      if (Math.abs(offTheLine(region, around, saved) ?? 0) < 1) pending.delete(AROUND);
      else pending.set(AROUND, saved[AROUND] ?? 0);
      return true;
    };
    /** Where the box stood, and how high its page was, when that was quiet with something above the line still missing. */
    let waits: { readonly top: number; readonly high: number } | undefined;
    /** Nobody touched the page, and still another hand than this one moved the box: what is searched in a page, a Tab from beside it, or a page that follows its own end. A page that became shorter moves the box too, and is none. */
    const movedByOthers = (): boolean =>
      around !== null &&
      waits !== undefined &&
      Math.abs(around.scrollTop - waits.top) >= 1 &&
      (around.scrollHeight >= waits.high || around.scrollTop + around.clientHeight < around.scrollHeight - 1);
    /** At once, not at the next change of the page: from here on the box is heard as the reader's. */
    const onMoved = (event: Event): void => {
      if (event.target === around && movedByOthers()) stop();
    };
    const standsAt = (box: HTMLElement) => ({ top: box.scrollTop, high: box.scrollHeight });
    const attempt = (final: boolean): void => {
      if (movedByOthers()) {
        stop();
        place.current?.note();
        return;
      }
      const byLine = toTheLine();
      if (waits !== undefined && around !== null) waits = standsAt(around);
      const isShort = final && pending.has(AROUND);
      for (const [path, top] of pending) {
        if (byLine && path === AROUND) continue;
        const element = path === AROUND ? around : elementAtPath(region, path);
        if (element === null) continue;
        const target = restorableTop(top, element, final);
        if (target === undefined) continue;
        element.scrollTop = target;
        pending.delete(path);
        hold(element);
      }
      if (quiet !== null) clearTimeout(quiet);
      if (final) {
        release();
        if (!isShort) letGo();
      } else if (pending.size === 0) quiet = setTimeout(rested, SCROLL_RESTORE_QUIET_MS);
    };
    const deadline = setTimeout(
      () => attempt(true),
      pending.has(AROUND) ? AROUND_PATIENCE_MS : SCROLL_RESTORE_PATIENCE_MS,
    );
    /** The line stands, and above it the page is not as high as it was. */
    const isUnfinished = (): boolean =>
      around !== null &&
      offTheLine(region, around, saved) !== undefined &&
      Math.abs(around.scrollTop - (saved[AROUND] ?? around.scrollTop)) >= 1;
    /** It stands: the place as it is now, for the page may have another height than when it was left. */
    const rested = (): void => {
      const stands = around !== null && held.has(around);
      if (around !== null && isUnfinished()) waits = standsAt(around);
      else stop();
      if (stands) place.current?.note();
    };
    /** Nothing is put back any more. */
    function release(): void {
      unwatch();
      around?.removeEventListener('scroll', onMoved, { capture: true });
      clearTimeout(deadline);
      if (quiet !== null) clearTimeout(quiet);
      for (const [element, anchoring] of held) element.style.overflowAnchor = anchoring;
      held.clear();
    }
    /** The box is the reader's again, and its place is noted. */
    function letGo(): void {
      putting.current = false;
      for (const type of READER_INPUT) hand.removeEventListener(type, stop, { capture: true });
    }
    function stop(): void {
      release();
      letGo();
    }
    const unwatch = watchGrowth(region, () => attempt(false));
    for (const type of READER_INPUT) hand.addEventListener(type, stop, { capture: true, passive: true });
    around?.addEventListener('scroll', onMoved, { capture: true, passive: true });
    attempt(false);
    return stop;
  }, [entryKey, memory, regionRef]);
}
