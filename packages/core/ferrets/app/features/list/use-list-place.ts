/**
 * THE PHONE'S FERRET LIST KEEPS ITS PLACE. A person scrolls far down the list, opens a chat and comes back (the browser's Back, the
 * Ferrets tab, a link): the list stands where it was left. The shell's page memory could not do it for a list: it keeps one place per
 * history entry, and the Ferrets tab is a NEW entry that starts at the top.
 *
 * What is kept is ONE NUMBER per machine (the list's scroll offset), in the shell's own scroll memory (`useListPlaceSlot`, this tab
 * only). Nothing else is stored: the ferret the reader was just in is read from the chat place the memory already holds.
 *
 *   - A FIRST VISIT has no number and starts at the top, as it always did.
 *   - THE LIST CHANGED meanwhile (a row above came or went, the order changed): the number may now point at other rows, so the ferret
 *     the reader was just in wins: when its row is not in sight after the number is put back, it is brought into the middle. A ferret
 *     that is not in the list (stopped and hidden, another filter) changes nothing.
 *   - A CHAT OPENED FROM A LINK leaves no list number; the list then starts at the top, and a number from an earlier visit is simply
 *     used.
 *   - Rows arrive after the page mounts, so the put-back waits for the list to be tall enough and keeps landing until it has been quiet
 *     for half a second; the reader's own scroll, touch, key or click ends it at once.
 *
 * Only the page list on a phone: the wide side column and the drawer's list are left as they were. The list opts out of the shell's
 * per-entry memory (`data-scroll-memory="off"`) so two memories never pull one scroller.
 */
import { useListPlaceSlot } from '@ferretry/app';
import { useEffect, useLayoutEffect } from 'react';

/** How long a put-back waits for the rows before it settles for what there is. */
const PATIENCE_MS = 4_000;
/** How long the list must go without a change before the put-back is over. */
const QUIET_MS = 500;
const READER_INPUT = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

interface Box {
  readonly top: number;
  readonly bottom: number;
}

/** Is the row wholly outside the list's visible window? (A row half in sight counts as in sight.) */
export const rowOutOfSight = (row: Box, view: Box): boolean => row.bottom <= view.top || row.top >= view.bottom;

/** The ferret id inside a chat's memory key (`daemonFerretKey`: `[daemon, ferret, item?]`), for this machine only. */
export const ferretOfChatKey = (key: string | null, machine: string): string | null => {
  if (key === null) return null;
  try {
    const parts: unknown = JSON.parse(key);
    return Array.isArray(parts) && parts[0] === machine && typeof parts[1] === 'string' ? parts[1] : null;
  } catch {
    return null;
  }
};

/** `element` is the list's scroll box once it is drawn (a state set by a callback ref: the list is not drawn while the machine answers). */
export function useListPlace(element: HTMLElement | null, machine: string | undefined, active: boolean): void {
  const slot = useListPlaceSlot(active ? machine : undefined);

  // ---- REMEMBER: the offset, once per frame ------------------------------------------------------------------------
  useEffect(() => {
    if (element === null || slot === undefined || element.closest('.fy-drawer') !== null) return;
    let frame: number | null = null;
    const write = (): void => {
      frame = null;
      // A list being taken away (or emptied) is clamped to 0 by the browser and says so with a scroll: that is not where the reader left it.
      if (!element.isConnected || element.clientHeight === 0 || element.scrollHeight <= element.clientHeight) return;
      slot.write(element.scrollTop);
    };
    const onScroll = (): void => {
      frame ??= requestAnimationFrame(write);
    };
    element.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      element.removeEventListener('scroll', onScroll);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [element, slot]);

  // ---- PUT BACK: before the first paint where the rows are already there ---------------------------------------------
  useLayoutEffect(() => {
    if (element === null || slot === undefined || machine === undefined || element.closest('.fy-drawer') !== null)
      return;
    element.dataset.scrollMemory = 'off';
    const saved = slot.read();
    if (saved === null) return;
    const ferret = ferretOfChatKey(saved.lastChat, machine);
    const previousAnchor = element.style.overflowAnchor;
    let quiet: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const attempt = (final: boolean): void => {
      if (stopped) return;
      const rows = element.querySelector('[data-sbar-session]') !== null;
      const max = Math.max(0, element.scrollHeight - element.clientHeight);
      if (!final && (!rows || saved.top > max)) return;
      element.style.overflowAnchor = 'none';
      element.scrollTop = Math.min(saved.top, max);
      const row = ferret === null ? null : element.querySelector(`[data-sbar-session="${CSS.escape(ferret)}"]`);
      if (row !== null && rowOutOfSight(row.getBoundingClientRect(), element.getBoundingClientRect()))
        row.scrollIntoView({ block: 'center' });
      if (quiet !== null) clearTimeout(quiet);
      quiet = setTimeout(stop, QUIET_MS);
    };
    const observer = new MutationObserver(() => attempt(false));
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => attempt(false));
    const deadline = setTimeout(() => attempt(true), PATIENCE_MS);
    function stop(): void {
      if (stopped) return;
      stopped = true;
      observer.disconnect();
      resize?.disconnect();
      clearTimeout(deadline);
      if (quiet !== null) clearTimeout(quiet);
      element.style.overflowAnchor = previousAnchor;
      for (const type of READER_INPUT) element.removeEventListener(type, stop, { capture: true });
    }
    observer.observe(element, { childList: true, subtree: true });
    resize?.observe(element);
    for (const type of READER_INPUT) element.addEventListener(type, stop, { capture: true, passive: true });
    attempt(false);
    return stop;
  }, [element, slot, machine]);
}
