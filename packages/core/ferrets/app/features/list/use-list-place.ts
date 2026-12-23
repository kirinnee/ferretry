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
 *     the reader was just in wins: when its row is not in sight after the number is put back, it is brought into the middle. It wins
 *     ONLY when its chat was left AFTER the list was (the store's order says so): an old chat never pulls a list scrolled elsewhere
 *     since. A ferret that is not in the list (stopped and hidden, another filter) changes nothing.
 *   - THE LIST GOT SHORTER (a ferret ended): the number is larger than the list; it lands at the foot as soon as rows are there and is
 *     corrected while the list still grows. No wait, no late jump.
 *   - A CHAT OPENED FROM A LINK leaves no list number; the list then starts at the top, and a number from an earlier visit is simply
 *     used.
 *   - Rows arrive after the page mounts, so the put-back keeps landing while the list changes. IT ENDS FOR SURE: after 4 s in every case
 *     (a busy list cannot hold the scroller), after half a second without a change, and at the reader's own wheel, touch, key or click.
 *
 * Only the page list on a phone: the wide side column and the drawer's list are left as they were. The list opts out of the shell's
 * per-entry memory (`data-scroll-memory="off"`) so two memories never pull one scroller.
 */
import { useListPlaceSlot } from '@ferretry/app';
import { useEffect, useLayoutEffect, useRef } from 'react';

/** The longest a put-back may hold the scroller, whatever the list does. */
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
  /** True while a put-back holds the list: its own scrolls are not the reader's place and are never written. */
  const holding = useRef(false);

  // ---- REMEMBER: the offset, once per frame ------------------------------------------------------------------------
  useEffect(() => {
    if (element === null || slot === undefined || element.closest('.fy-drawer') !== null) return;
    let frame: number | null = null;
    const write = (): void => {
      frame = null;
      // A list being taken away (or emptied) is clamped to 0 by the browser and says so with a scroll: that is not where the reader left it.
      if (!element.isConnected || element.clientHeight === 0 || element.scrollHeight <= element.clientHeight) return;
      if (holding.current) return;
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
    // The reader's tap on Mine / All / Agents sits beside the list box, so the whole ferret page is listened to.
    const page = element.closest<HTMLElement>('[data-ferret-list]') ?? element;
    return putBack(element, saved.top, ferretOfChatKey(saved.lastChat, machine), {
      observe: observeChanges,
      page,
      onEnd: reason => {
        holding.current = false;
        delete element.dataset.listPlace;
        // Written ONCE when the hold ends (quiet, patience, the reader), so a tap on a row stores the list first and the chat after it.
        // A list taken away is not where the reader left it.
        if (reason !== 'away' && element.isConnected && element.scrollHeight > element.clientHeight)
          slot.write(element.scrollTop);
      },
      onStart: () => {
        holding.current = true;
        // A state anyone can wait for (a test, a screen reader's tooling): the list is still being put back.
        element.dataset.listPlace = 'holding';
      },
    });
  }, [element, slot, machine]);
}

/** What a put-back is told about its surroundings, so a test can drive it without a browser. */
export type PutBackEnd = 'quiet' | 'patience' | 'reader' | 'away';

export interface PutBackClock {
  after(run: () => void, ms: number): unknown;
  cancel(handle: unknown): void;
}

const realClock: PutBackClock = {
  after: (run, ms) => setTimeout(run, ms),
  cancel: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface PutBackOptions {
  readonly patienceMs?: number;
  readonly quietMs?: number;
  /** Where the reader's own wheel, touch, key or click is heard: the whole page of the list, not only its box. */
  readonly page?: HTMLElement;
  /** The timers it waits with; a test hands in a clock it moves by hand, so no unit case depends on how busy the machine is. */
  readonly clock?: PutBackClock;
  /** The put-back holds the list from here until `onEnd`: nothing it does is written as the reader's place. */
  readonly onStart?: () => void;
  /** Why it ended: a quiet moment, its patience, the reader's own input, or the list being taken away. */
  readonly onEnd?: (reason: PutBackEnd) => void;
  /** Calls `changed` whenever the list's rows or its size change; returns how to stop watching. */
  readonly observe: (element: HTMLElement, changed: () => void) => () => void;
}

/** The real watch: rows added or removed, and the box resized. */
export const observeChanges = (element: HTMLElement, changed: () => void): (() => void) => {
  const mutations = new MutationObserver(changed);
  const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(changed);
  mutations.observe(element, { childList: true, subtree: true });
  resize?.observe(element);
  return () => {
    mutations.disconnect();
    resize?.disconnect();
  };
};

/**
 * Puts the list back at `top` (or the nearest place the list has: a list that got shorter lands at its foot AT ONCE, and is corrected
 * while it grows), with the ferret just left in sight when `ferret` is named and its row is not. Returns how to end it.
 *
 * IT ENDS FOR SURE: after `patienceMs` in every case (a busy list that keeps changing cannot hold the scroller for somebody who scrolls
 * without touch or keys), after `quietMs` without a change, and at the reader's own wheel, touch, key or click.
 */
export function putBack(
  element: HTMLElement,
  top: number,
  ferret: string | null,
  {
    patienceMs = PATIENCE_MS,
    quietMs = QUIET_MS,
    observe,
    page = element,
    clock = realClock,
    onStart,
    onEnd,
  }: PutBackOptions,
): () => void {
  const previousAnchor = element.style.overflowAnchor;
  let quiet: unknown = null;
  let stopped = false;
  let unwatch: (() => void) | null = null;
  const attempt = (): void => {
    if (stopped || element.querySelector('[data-sbar-session]') === null) return;
    const max = Math.max(0, element.scrollHeight - element.clientHeight);
    element.style.overflowAnchor = 'none';
    element.scrollTop = Math.min(top, max);
    const row =
      ferret === null ? null : element.querySelector(`[data-sbar-session="${ferret.replace(/["\\]/g, '\\$&')}"]`);
    if (row !== null) {
      // The list's own offset and nothing else moves (scrollIntoView would move every scroller around the row).
      const box = element.getBoundingClientRect();
      const at = row.getBoundingClientRect();
      if (rowOutOfSight(at, box)) element.scrollTop += at.top + at.height / 2 - (box.top + box.height / 2);
    }
    if (quiet !== null) clock.cancel(quiet);
    // A list still too short for the number is still arriving: only the patience and the reader end it, never a quiet moment.
    quiet = top > max ? null : clock.after(() => stop('quiet'), quietMs);
  };
  const deadline = clock.after(() => stop('patience'), patienceMs);
  const byReader = (): void => stop('reader');
  function stop(reason: PutBackEnd): void {
    if (stopped) return;
    stopped = true;
    unwatch?.();
    clock.cancel(deadline);
    if (quiet !== null) clock.cancel(quiet);
    element.style.overflowAnchor = previousAnchor;
    onEnd?.(reason);
    for (const type of READER_INPUT) page.removeEventListener(type, byReader, { capture: true });
  }
  unwatch = observe(element, attempt);
  for (const type of READER_INPUT) page.addEventListener(type, byReader, { capture: true, passive: true });
  onStart?.();
  attempt();
  return () => stop('away');
}
