/**
 * A LINK TO A HEADING OF A MARKDOWN FILE (`other.md#intro`) lands on that heading: the file opens, and the pane scrolls to the
 * heading once the text is drawn (Durian reads a document after the first paint, and a file may load slowly). Once per
 * request, so a reader who scrolled on is never pulled back. A heading that is not there leaves the file at its top and says
 * nothing: no sentence claims a place the file does not have.
 */
import { type RefObject, useEffect, useRef } from 'react';
import { scrollFileLineIntoView } from './files-tab-model.ts';

/** How long a drawn document is waited for before the request is let go. */
export const HEADING_WAIT_MS = 10_000;

const HEADINGS = 'h1,h2,h3,h4,h5,h6,[data-demoted-heading]';

/**
 * A drawn heading's id is the document's own prefix and then its slug (`dh-_r_0_-setup-steps`, `dh-1a2b3c-setup-steps`): the prefix is
 * `dh-`, one run with no hyphen, and a hyphen, so what a link wrote (`#setup-steps`) is what follows it. An id with no such prefix
 * (the shell's Markdown) is its own slug.
 */
const slugOf = (id: string): string => id.replace(/^dh-[^-]*-/u, '');

/** The heading whose slug is `slug` (what the link wrote; the exact case first, any case second), or null. */
export const findHeading = (pane: ParentNode, slug: string): Element | null => {
  const lower = slug.toLowerCase();
  let loose: Element | null = null;
  for (const heading of pane.querySelectorAll(HEADINGS)) {
    const own = slugOf(heading.id);
    if (own === slug) return heading;
    if (loose === null && own.toLowerCase() === lower) loose = heading;
  }
  return loose;
};

export interface HeadingLanding {
  readonly paneRef: RefObject<HTMLElement | null>;
  /** The request, new for every ask; undefined when the tab asked for none. */
  readonly request: { readonly id: string } | undefined;
  /** The file's text is here and drawn as Markdown (not source lines, raw or a diff). */
  readonly ready: boolean;
  readonly scroll?: (pane: HTMLElement, target: Element) => void;
  readonly waitMs?: number;
}

const upperThird = (pane: HTMLElement, target: Element): void => scrollFileLineIntoView(pane, target);

export function useHeadingLanding({
  paneRef,
  request,
  ready,
  scroll = upperThird,
  waitMs = HEADING_WAIT_MS,
}: HeadingLanding): void {
  const landed = useRef<object | null>(null);
  useEffect(() => {
    if (request === undefined || !ready || landed.current === request) return undefined;
    const pane = paneRef.current;
    if (pane === null) return undefined;
    const land = (): boolean => {
      const target = findHeading(pane, request.id);
      if (target === null) return false;
      landed.current = request;
      scroll(pane, target);
      return true;
    };
    if (land()) return undefined;
    // The document is drawn after the file arrives: look again as it fills, for as long as it may take, then let go.
    const observer = new MutationObserver(() => {
      if (land()) stop();
    });
    const timer = setTimeout(() => {
      landed.current = request;
      stop();
    }, waitMs);
    function stop(): void {
      observer.disconnect();
      clearTimeout(timer);
    }
    observer.observe(pane, { childList: true, subtree: true });
    return stop;
  }, [paneRef, request, ready, scroll, waitMs]);
}
