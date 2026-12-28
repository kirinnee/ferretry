/**
 * GOING TO ONE PLACE OF A PAGE THAT IS STILL FILLING (a comment, a line, a job named by the link that led here): the parts of a page are
 * read one after another, so the place is looked for whenever the page changes, scrolled to once, and marked. A person who scrolls
 * meanwhile is not pulled away.
 */
import { useEffect, useState } from 'react';
import './go-to.css';

/** The mark on what a link led to, until another place is gone to. */
export const HERE = 'data-gh-here';
/** After this long (ms) without the place on the page, the page says so; it is still gone to when it does come. */
export const MISSING_MS = 12_000;

export type Going = 'nowhere' | 'going' | 'there' | 'missing';

/**
 * @param root What the place is looked for in.
 * @param find The place's elements, the first is scrolled to; none while it is not there.
 * @param key Names the asked place AND the asking: a new key goes again. Empty: nowhere to go.
 * @param mark False: the place is only brought into view, and what is marked stays marked.
 */
export function useGoTo(
  root: HTMLElement | null,
  find: (root: HTMLElement) => readonly HTMLElement[],
  key: string,
  mark = true,
): Going {
  const [state, setState] = useState<{ readonly key: string; readonly going: Going }>({ key: '', going: 'nowhere' });
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` names what \`find\` looks for
  useEffect(() => {
    if (root === null || key === '') return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const watcher = new MutationObserver(() => look());
    const stop = (): void => {
      watcher.disconnect();
      clearTimeout(timer);
      root.removeEventListener('wheel', left);
      root.removeEventListener('touchmove', left);
    };
    const left = (): void => {
      stop();
      setState({ key, going: 'nowhere' });
    };
    const look = (): boolean => {
      const found = find(root);
      const [first] = found;
      if (first === undefined) return false;
      stop();
      if (mark) {
        for (const old of root.querySelectorAll(`[${HERE}]`)) old.removeAttribute(HERE);
        for (const each of found) each.setAttribute(HERE, '');
      }
      for (let up = first.parentElement; up !== null; up = up.parentElement)
        if (up instanceof HTMLDetailsElement) up.open = true;
      first.scrollIntoView?.({ block: 'center' });
      setState({ key, going: 'there' });
      return true;
    };
    if (look()) return stop;
    setState({ key, going: 'going' });
    watcher.observe(root, { childList: true, subtree: true });
    root.addEventListener('wheel', left, { passive: true });
    root.addEventListener('touchmove', left, { passive: true });
    timer = setTimeout(() => setState({ key, going: 'missing' }), MISSING_MS);
    return stop;
  }, [root, key, mark]);
  return state.key === key ? state.going : key === '' ? 'nowhere' : 'going';
}
