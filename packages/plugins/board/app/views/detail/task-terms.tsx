/**
 * THE JARGON OF A TASK, explained where it is read. Each term the item spells out (`terms`) is drawn with a
 * dotted underline the first time a text on the task uses it — in the premise, the context and the options — and a
 * tap (or Enter, it is focusable) shows what it means right under it. The task's folding Terms list holds them all.
 *
 * The mark is made on the rendered text (`term-marks.ts`), as a link to `#fy-term-<n>`, never in the source the one
 * Work renderer draws; `TermLayer` takes the click before the link does, so a term never navigates. Code and existing
 * links are never marked.
 *
 * The layer watches its CHILDREN WRAPPER, never itself: the tip is drawn beside that wrapper, so opening or closing it
 * is no change to what is marked, and the link a keyboard reader activated stays the link they are on. When a re-mark
 * (the renderer answered late) must replace the focused link, focus moves to the new link of the same term.
 */

import type { BoardTerm } from '../../../contract/index.ts';
import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { clearTermMarks, markTerms } from './term-marks.ts';

const TERM_HREF = '#fy-term-';
/** The tip's width, as the stylesheet draws it (`.fy-term-tip`). */
const TIP_WIDTH = 240;

interface OpenTerm {
  readonly index: number;
  readonly left: number;
  readonly top: number;
}

const termIndex = (target: EventTarget | null): { readonly index: number; readonly element: HTMLElement } | null => {
  if (!(target instanceof Element)) return null;
  const link = target.closest(`a[href^="${TERM_HREF}"]`);
  if (!(link instanceof HTMLElement)) return null;
  const index = Number(link.getAttribute('href')?.slice(TERM_HREF.length));
  return Number.isInteger(index) ? { index, element: link } : null;
};

/** The task's term layer: takes a term's tap, shows its meaning under it, and closes on Esc or a tap elsewhere. */
export function TermLayer({
  terms,
  renderProse,
  children,
}: {
  readonly terms: readonly BoardTerm[];
  readonly renderProse: (text: string) => ReactNode;
  readonly children: ReactNode;
}) {
  const root = useRef<HTMLDivElement | null>(null);
  const body = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState<OpenTerm | null>(null);

  // The terms are marked on what is drawn, and again whenever the renderer changes it (Durian answers after the first paint).
  useLayoutEffect(() => {
    const layer = body.current;
    if (layer === null || terms.length === 0) return undefined;
    const apply = (): void => {
      observer.disconnect();
      const focused = termIndex(layer.ownerDocument.activeElement);
      markTerms(layer, terms);
      // A re-mark replaces every term link; the reader stays on the same term.
      if (focused !== null) layer.querySelector<HTMLElement>(`a[href="${TERM_HREF}${String(focused.index)}"]`)?.focus();
      observer.observe(layer, { characterData: true, childList: true, subtree: true });
    };
    const observer = new MutationObserver(apply);
    apply();
    return () => {
      observer.disconnect();
      clearTermMarks(layer);
    };
  }, [terms]);

  useEffect(() => {
    if (open === null) return;
    const close = (event: Event): void => {
      if (termIndex(event.target) === null) setOpen(null);
    };
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [open]);

  const onClickCapture = (event: MouseEvent<HTMLDivElement>): void => {
    const hit = termIndex(event.target);
    if (hit === null) return;
    event.preventDefault();
    event.stopPropagation();
    if (open?.index === hit.index) {
      setOpen(null);
      return;
    }
    const box = root.current?.getBoundingClientRect();
    const at = hit.element.getBoundingClientRect();
    // Under the term, kept inside the task: a tip near the right edge moves left rather than run off it.
    const room = (box?.width ?? TIP_WIDTH) - TIP_WIDTH;
    setOpen({
      index: hit.index,
      left: Math.min(at.left - (box?.left ?? 0), room),
      top: at.bottom - (box?.top ?? 0),
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape' && open !== null) {
      event.stopPropagation();
      setOpen(null);
    }
  };

  const term = open === null ? undefined : terms[open.index];
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the terms inside are links, which take the keys themselves
    <div className="fy-terms-layer" onClickCapture={onClickCapture} onKeyDown={onKeyDown} ref={root}>
      <div className="fy-terms-body" ref={body}>
        {children}
      </div>
      {open === null || term === undefined ? null : (
        <div
          className="fy-term-tip"
          data-card-term-tip={term.term}
          role="status"
          style={{ left: `${String(Math.max(0, open.left))}px`, top: `${String(open.top + 4)}px` }}
        >
          <strong>{term.term}</strong> {renderProse(term.meaning)}
        </div>
      )}
    </div>
  );
}
