/**
 * A LINK TO A HEADING OF A TEXT (`other.md#intro`: a file, a page of a design) lands on that heading: the text opens, and the pane scrolls
 * to the heading once it is drawn (Durian reads a document after the first paint, and a text may load slowly). ONCE per request:
 * when it has landed, run out or been overtaken by the reader, the request is SETTLED and the tab forgets it, so coming back to
 * the tab (or to a restored workspace) never pulls a reader who scrolled on. A heading that is not there leaves the text where
 * it was and says nothing: no sentence claims a place the text does not have.
 */
import { type RefObject, useEffect, useRef } from 'react';

/** How long a drawn document is waited for before the request is let go. */
const HEADING_WAIT_MS = 10_000;

const HEADINGS = 'h1,h2,h3,h4,h5,h6,[data-demoted-heading]';

/** The reader taking over: any of these on the pane means the heading is no longer wanted. */
const READER_TAKES_OVER = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;

/**
 * A drawn heading's id is the document's own prefix and then its slug (`dh-_r_0_-setup-steps`, `dh-1a2b3c-setup-steps`): the prefix is
 * `dh-`, one run with no hyphen, and a hyphen, so what a link wrote (`#setup-steps`) is what follows it. An id with no such prefix
 * (the shell's Markdown) is its own slug.
 */
const slugOf = (id: string): string => id.replace(/^dh-[^-]*-/u, '');

/** A heading's words as they are compared: letters and digits of any alphabet, in small letters. */
export const headingWords = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * The heading a request names, or null: by its slug (what the link wrote; the exact case first, any case second), else by its words
 * (a search result knows a heading by them). `nth` picks among headings of the same words, the first one is 0. A page drawn in parts gives each
 * part its own slugs, so `why-1`, the second "Why" of a text, is then found by its words and its number.
 */
export const findHeading = (pane: ParentNode, id: string, nth?: number): Element | null => {
  const lower = id.toLowerCase();
  const words = headingWords(id);
  let loose: Element | null = null;
  const same: Element[] = [];
  for (const heading of pane.querySelectorAll(HEADINGS)) {
    const own = slugOf(heading.id);
    if (nth === undefined && own === id) return heading;
    if (loose === null && own.toLowerCase() === lower) loose = heading;
    if (words !== '' && headingWords(heading.textContent ?? '') === words) same.push(heading);
  }
  if (nth !== undefined) return same[nth] ?? same[0] ?? null;
  const [, first, number] = /^(.+)-([1-9]\d{0,3})$/u.exec(id) ?? [];
  return loose ?? same[0] ?? (first === undefined ? null : theNumbered(pane, headingWords(first), Number(number)));
};
const theNumbered = (pane: ParentNode, words: string, nth: number): Element | null =>
  words === ''
    ? null
    : ([...pane.querySelectorAll(HEADINGS)].filter(each => headingWords(each.textContent ?? '') === words)[nth] ??
      null);

/** What is landed on: a heading's slug or its words, and which one of several with the same words. */
export interface HeadingRequest {
  readonly id: string;
  readonly nth?: number;
}

export interface HeadingLanding {
  readonly paneRef: RefObject<HTMLElement | null>;
  /** The request, new for every ask; undefined when the tab asked for none. */
  readonly request: HeadingRequest | undefined;
  /** The text is here and drawn as Markdown (not source lines, raw or a diff). */
  readonly ready: boolean;
  /** The request is over (landed, run out or overtaken): the tab drops it. */
  readonly onSettled?: (request: HeadingRequest) => void;
  readonly scroll?: (pane: HTMLElement, target: Element) => void;
  readonly waitMs?: number;
}

/**
 * Scrolls a target to the pane's upper third. Deliberately NOT `scrollIntoView`: that walks every scrollable ancestor and
 * drags the transcript (or the page) behind the side pane along with it.
 */
export const scrollToUpperThird = (
  pane: Pick<HTMLElement, 'clientHeight' | 'scrollTop' | 'getBoundingClientRect'>,
  target: Pick<Element, 'getBoundingClientRect'>,
): void => {
  const offset = pane.scrollTop + target.getBoundingClientRect().top - pane.getBoundingClientRect().top;
  pane.scrollTop = Math.max(0, offset - Math.floor(pane.clientHeight / 3));
};

export function useHeadingLanding({
  paneRef,
  request,
  ready,
  onSettled,
  scroll = scrollToUpperThird,
  waitMs = HEADING_WAIT_MS,
}: HeadingLanding): void {
  const settled = useRef<object | null>(null);
  const settle = useRef(onSettled);
  settle.current = onSettled;
  // The request of the newest render: an observation armed for an older one never scrolls, even if its callback runs before its cleanup.
  const newest = useRef(request);
  newest.current = request;
  useEffect(() => {
    if (request === undefined || !ready || settled.current === request) return undefined;
    const pane = paneRef.current;
    if (pane === null) return undefined;
    let observer: MutationObserver | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = (): void => {
      observer?.disconnect();
      clearTimeout(timer);
      for (const kind of READER_TAKES_OVER) pane.removeEventListener(kind, done);
    };
    const done = (): void => {
      settled.current = request;
      stop();
      settle.current?.(request);
    };
    const land = (): boolean => {
      if (newest.current !== request) return false;
      const target = findHeading(pane, request.id, request.nth);
      if (target === null) return false;
      scroll(pane, target);
      return true;
    };
    if (land()) {
      done();
      return undefined;
    }
    // The document is drawn after the file arrives: look again as it fills, for as long as it may take, then let go. A reader
    // who scrolls, taps or types meanwhile is not pulled away later.
    observer = new MutationObserver(() => {
      if (land()) done();
    });
    timer = setTimeout(done, waitMs);
    for (const kind of READER_TAKES_OVER) pane.addEventListener(kind, done, { passive: true });
    observer.observe(pane, { childList: true, subtree: true });
    return stop;
  }, [paneRef, request, ready, scroll, waitMs]);
}
