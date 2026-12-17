import type { InlineDef } from 'durian-hypermedia/react/strict';
import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { type TermData, termMatch, type TermInline } from './with-terms.ts';

/** The inline name the glossary's terms are registered under (the document's `inlines` entry). */
export const TERM_INLINE_NAME = 'fy-term';

const isTermData = (data: unknown): data is TermData =>
  typeof data === 'object' &&
  data !== null &&
  typeof (data as TermData).term === 'string' &&
  typeof (data as TermData).meaning === 'string';

/** The prose box a tip is kept inside, or the window. */
const BOX = '.fy-work-prose, .fy-hm';

/**
 * ONE TERM OF A TASK'S GLOSSARY IN PROSE: the words as written, with a dotted underline, and what they mean right under them
 * when the reader asks (a tap, Enter or Space on the focusable word). Durian draws it for its `ref` node, so React owns the
 * element: opening and closing is this component's own state, the tip is its own child, and Escape and focus are its own
 * (Escape closes the tip and leaves the reader on the word; a tap elsewhere closes it). A re-render or a live rewrite of the
 * text updates this node in place and never replaces it, so a focused term stays focused.
 */
export function GlossaryTerm({ text, data }: { readonly text: string; readonly data: unknown }) {
  const [open, setOpen] = useState(false);
  const [shift, setShift] = useState(0);
  const word = useRef<HTMLButtonElement | null>(null);
  const tip = useRef<HTMLSpanElement | null>(null);
  const tipId = useId();

  useEffect(() => {
    if (!open) return undefined;
    const outside = (event: Event): void => {
      if (!(event.target instanceof Node) || !word.current?.parentElement?.contains(event.target)) setOpen(false);
    };
    const onEscape = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('click', outside);
    document.addEventListener('keydown', onEscape);
    return () => {
      document.removeEventListener('click', outside);
      document.removeEventListener('keydown', onEscape);
    };
  }, [open]);

  // A tip near the right edge moves left rather than run off the prose it sits in.
  useLayoutEffect(() => {
    const box = tip.current;
    if (!open || box === null) return;
    const edge = word.current?.closest(BOX)?.getBoundingClientRect().right ?? window.innerWidth;
    setShift(Math.min(0, edge - box.getBoundingClientRect().right));
  }, [open]);

  if (!isTermData(data)) return <>{text}</>;
  const onKeyDown = (event: KeyboardEvent<HTMLSpanElement>): void => {
    if (event.key !== 'Escape' || !open) return;
    event.stopPropagation();
    setOpen(false);
    word.current?.focus();
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the word inside is the button; this only takes Escape from it or its tip
    <span className="fy-term" data-fy-term={data.term} onKeyDown={onKeyDown}>
      <button
        aria-controls={open ? tipId : undefined}
        aria-expanded={open}
        className="fy-term__word"
        onClick={() => setOpen(value => !value)}
        ref={word}
        type="button"
      >
        {text}
      </button>
      {open ? (
        <span
          className="fy-term__tip"
          data-card-term-tip={data.term}
          id={tipId}
          ref={tip}
          role="status"
          style={{ transform: `translateX(${String(shift)}px)` }}
        >
          <strong>{data.term}</strong> {data.meaning}
        </span>
      ) : null}
    </span>
  );
}

/**
 * The glossary as one host inline, made from a task's terms: the pattern, what a match means (the term and its meaning) and
 * the component that draws it. `null` when the task has no usable term. The component is this module's one function, so a
 * new array of the same terms is a new definition that never remounts a term.
 */
export function glossaryInline(terms: readonly TermData[]): (TermInline & InlineDef) | null {
  const made = termMatch(terms);
  if (made === null) return null;
  const { match, kept } = made;
  const parse = (found: RegExpExecArray): TermData => {
    const at = found.findIndex((group, index) => index > 0 && group !== undefined);
    return kept[at - 1] as TermData;
  };
  return { name: TERM_INLINE_NAME, match, parse, Component: GlossaryTerm };
}
