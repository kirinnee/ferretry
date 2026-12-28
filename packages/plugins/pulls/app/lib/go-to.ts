/**
 * GOING TO ONE PLACE OF A PAGE THAT IS STILL FILLING (a comment, a line, a job named by the link that led here): the parts of a page are
 * read one after another, so the place is looked for whenever the page changes, scrolled to, and marked. What comes in later above it (the
 * comments on lines, a drawn page) would push it away again: a page that asks for it (`stay`) keeps the place where it is for a few
 * seconds more. A person who scrolls, presses or types on the page is not pulled away.
 */
import { useEffect, useState } from 'react';
import './go-to.css';

/** The mark on what a link led to, until another place is gone to. */
export const HERE = 'data-gh-here';
/** After this long (ms) without the place on the page, the page says so; it is still gone to when it does come. */
export const MISSING_MS = 12_000;
/** How long (ms) the place is kept where it is while the rest of the page comes in. */
export const STAY_MS = 6_000;
/** The place moved so far (px) by scrolling alone: the person went on (an iPhone's jump to the top sends no other event). */
const WENT_ON_PX = 40;

export type Going = 'nowhere' | 'going' | 'there' | 'missing';

/** What scrolls `place` on this page; `root` when nothing does (or nothing is laid out). */
const scrollerOf = (place: Element, root: HTMLElement): HTMLElement => {
  for (let up = place.parentElement; up !== null; up = up.parentElement)
    if (up.scrollHeight > up.clientHeight && /^(?:auto|scroll)$/u.test(getComputedStyle(up).overflowY)) return up;
  return root;
};

/** Brings a place into the middle; of one taller than the window its top, or the middle of a long file is all a person sees. */
const bring = (place: HTMLElement, scroller: HTMLElement): void => {
  const top = place.firstElementChild;
  const tall = scroller.clientHeight > 0 && place.getBoundingClientRect().height > scroller.clientHeight;
  (tall && top !== null ? top : place).scrollIntoView?.({ block: 'center' });
};

/**
 * @param root What the place is looked for in.
 * @param find The place's elements, the first is scrolled to; none while it is not there.
 * @param key Names the asked place AND the asking: a new key goes again. Empty: nowhere to go.
 * @param mark False: the place is only brought into view, and what is marked stays marked.
 * @param stay The place is kept in view while the page fills. `moment`: its mark goes away then too.
 */
export function useGoTo(
  root: HTMLElement | null,
  find: (root: HTMLElement) => readonly HTMLElement[],
  key: string,
  mark = true,
  stay?: 'marked' | 'moment',
): Going {
  const [state, setState] = useState<{ readonly key: string; readonly going: Going }>({ key: '', going: 'nowhere' });
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` names what \`find\` looks for
  useEffect(() => {
    if (root === null || key === '') return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** Once it was found: what scrolls it, and how far from that one's top it stood. */
    let held: { readonly scroller: HTMLElement; readonly from: number } | undefined;
    const acts = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const;
    const watcher = new MutationObserver(() => look());
    const stop = (): void => {
      watcher.disconnect();
      clearTimeout(timer);
      root.removeEventListener('wheel', left);
      root.removeEventListener('touchmove', left);
      for (const act of acts) for (const place of [root, held?.scroller]) place?.removeEventListener(act, stop);
      held?.scroller.removeEventListener('scroll', scrolled);
    };
    const scrolled = (): void => {
      const [first] = find(root);
      if (held === undefined || first === undefined) return;
      // Our own bringing ends where it is held, and what is drawn above it is answered before the page is painted (`look`).
      if (Math.abs(standsAt(first, held.scroller) - held.from) > WENT_ON_PX) stop();
    };
    const left = (): void => {
      stop();
      // It was reached already: the person goes on from there.
      if (held !== undefined) return;
      setState({ key, going: 'nowhere' });
    };
    const markThese = (found: readonly HTMLElement[]): void => {
      if (!mark) return;
      for (const old of root.querySelectorAll(`[${HERE}]`))
        if (!found.includes(old as HTMLElement)) old.removeAttribute(HERE);
      for (const each of found) if (!each.hasAttribute(HERE)) each.setAttribute(HERE, '');
    };
    const standsAt = (first: HTMLElement, scroller: HTMLElement): number =>
      first.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    const look = (): boolean => {
      const found = find(root);
      const [first] = found;
      if (first === undefined) return false;
      markThese(found);
      if (held !== undefined) {
        // Something came in above it, or it was drawn anew: back to where it stood.
        if (Math.abs(standsAt(first, held.scroller) - held.from) <= 1) return true;
        bring(first, held.scroller);
        held = { scroller: held.scroller, from: standsAt(first, held.scroller) };
        return true;
      }
      for (let up = first.parentElement; up !== null; up = up.parentElement)
        if (up instanceof HTMLDetailsElement) up.open = true;
      const scroller = scrollerOf(first, root);
      bring(first, scroller);
      setState({ key, going: 'there' });
      if (stay === undefined) {
        stop();
        return true;
      }
      clearTimeout(timer);
      held = { scroller, from: standsAt(first, scroller) };
      // On the whole page, not only in what scrolls: a press on a list beside the place is going on, too.
      for (const act of acts)
        for (const place of [root, scroller]) place.addEventListener(act, stop, { passive: true });
      scroller.addEventListener('scroll', scrolled, { passive: true });
      timer = setTimeout(stop, STAY_MS);
      return true;
    };
    root.addEventListener('wheel', left, { passive: true });
    root.addEventListener('touchmove', left, { passive: true });
    watcher.observe(root, { childList: true, subtree: true });
    if (!look()) {
      setState({ key, going: 'going' });
      timer = setTimeout(() => setState({ key, going: 'missing' }), MISSING_MS);
    }
    return stop;
  }, [root, key, mark, stay]);
  // The mark of a moment goes by itself, also when the person has scrolled on.
  const there = state.key === key && state.going === 'there';
  useEffect(() => {
    if (root === null || !there || stay !== 'moment') return undefined;
    const gone = setTimeout(() => {
      for (const old of root.querySelectorAll(`[${HERE}]`)) old.removeAttribute(HERE);
    }, STAY_MS);
    return () => clearTimeout(gone);
  }, [root, there, stay]);
  return state.key === key ? state.going : key === '' ? 'nowhere' : 'going';
}
