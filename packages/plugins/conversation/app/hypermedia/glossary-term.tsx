import { type ProseTerm, ShownTextProvider, useProseFocusTarget, WorkProse } from '@ferretry/app';
import type { InlineDef } from 'durian-hypermedia/react/strict';
import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Reading } from './durian-reader.ts';
import { withIdPrefix } from './with-id-prefix.ts';
import { type TermInline, type TermNode, termMatch, withTerms } from './with-terms.ts';

/** The inline name the glossary's terms are registered under (the document's `inlines` entry). */
export const TERM_INLINE_NAME = 'fy-term';

const isTermNode = (data: unknown): data is TermNode =>
  typeof data === 'object' &&
  data !== null &&
  typeof (data as TermNode).term === 'string' &&
  typeof (data as TermNode).meaning === 'string' &&
  typeof (data as TermNode).epoch === 'string';

/** The prose box a tip sits in and is kept inside. */
const BOX = '.fy-work-prose, .fy-hm';
/** The gap between the words and their tip, in pixels. */
const GAP = 4;

/** Where a tip goes inside its box: under the words, moved left so it never runs past the box's right edge, never past its left. */
export function placeTip(anchor: DOMRect, frame: DOMRect, tipWidth: number): { left: number; top: number } {
  return {
    left: Math.max(0, Math.min(anchor.left - frame.left, frame.width - tipWidth)),
    top: anchor.bottom - frame.top + GAP,
  };
}

/**
 * ONE TERM OF A TASK'S GLOSSARY IN PROSE: the words as written, with a dotted underline, and what they mean right under them
 * when the reader asks (a tap, Enter or Space on the focusable word). Durian draws it for its `ref` node, so React owns the
 * element: opening and closing is this component's own state, and Escape and focus are its own (Escape closes the tip and
 * leaves the reader on the word; a tap elsewhere closes it).
 *
 * A TIP BELONGS TO THE TEXT IT WAS OPENED ON. Durian draws a term by its place in the document, so React would carry an open tip
 * to whatever term lands in that place after a rewrite. Every term node carries the `epoch` of the document it was made for (its
 * text and the glossary), and a tip that was opened under another epoch is closed: any change of the text closes an open tip, and
 * none moves to another term. The word itself is updated in place, so Durian's own element would stay focused, now on a DIFFERENT
 * term, and the next Enter would open it: when the epoch under a focused word (or a focused tip) ends, focus moves to the Work
 * text's box (`WorkProse`, `tabIndex={-1}`, reached through `useProseFocusTarget`), which is never a term. Where the word or tip is
 * REMOVED instead (the term is gone from the new text), the box's own watch puts focus there after the commit.
 *
 * THE MEANING IS WORK TEXT: it is drawn by `WorkProse` (Markdown, our references, the same proof), with no glossary of its own,
 * so a term inside a tip is plain. A block of prose cannot sit inside the sentence, so the tip is drawn into the prose box the
 * term is in and placed from measurements of the words and the box (`placeTip`), never from a transform the tip already wears.
 * Its look is the design system's popover (`kt-popover`: surface, edge, shadow); the design system gives that class no placement,
 * as its own select box also places its popover itself.
 */
export function GlossaryTerm({ text, data }: { readonly text: string; readonly data: unknown }) {
  const node = isTermNode(data) ? data : undefined;
  const epoch = node?.epoch;
  const [state, setState] = useState<{ readonly open: boolean; readonly epoch: string | undefined }>({
    open: false,
    epoch,
  });
  // A tip opened under another text is closed (state derived while rendering, so the old tip is never painted).
  if (state.epoch !== epoch) setState({ open: false, epoch });
  const open = state.open && state.epoch === epoch;
  const setOpen = (next: boolean): void => setState({ open: next, epoch });
  const [place, setPlace] = useState({ left: 0, top: 0 });
  const word = useRef<HTMLButtonElement | null>(null);
  const tip = useRef<HTMLDivElement | null>(null);
  const tipId = useId();
  const frame = word.current?.closest(BOX) ?? word.current?.parentElement ?? null;

  useEffect(() => {
    if (!open) return undefined;
    const outside = (event: Event): void => {
      const target = event.target;
      if (
        !(target instanceof Node) ||
        !(word.current?.parentElement?.contains(target) || tip.current?.contains(target))
      )
        setState({ open: false, epoch });
    };
    const onEscape = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') setState({ open: false, epoch });
    };
    document.addEventListener('click', outside);
    document.addEventListener('keydown', onEscape);
    return () => {
      document.removeEventListener('click', outside);
      document.removeEventListener('keydown', onEscape);
    };
  }, [open, epoch]);

  // The text under a focused term was rewritten and this word was kept: its element now holds whatever term landed in this place, so the
  // reader is moved off it, onto the Work text's own box (a stable ref). A word or tip that was REMOVED is the box's own watch (`WorkProse`).
  const focusTarget = useProseFocusTarget();
  const seen = useRef(epoch);
  useLayoutEffect(() => {
    if (seen.current === epoch) return;
    seen.current = epoch;
    const active = document.activeElement;
    if (active === null || !(word.current?.contains(active) || tip.current?.contains(active))) return;
    focusTarget?.current?.focus({ preventScroll: true });
  }, [epoch, focusTarget]);

  // Placed before the first paint of every opening, from the words and the box as they are now, and again whenever the tip's own size or the
  // prose box's changes: the meaning is read after the tip opens (the stand-in text, then the document), and a tip placed once at the
  // size of the stand-in would sit where the document no longer fits.
  useLayoutEffect(() => {
    const box = tip.current;
    const anchor = word.current;
    if (!open || box === null || anchor === null || frame === null) return undefined;
    const measure = (): void => {
      const next = placeTip(
        anchor.getBoundingClientRect(),
        frame.getBoundingClientRect(),
        box.getBoundingClientRect().width,
      );
      setPlace(known => (known.left === next.left && known.top === next.top ? known : next));
    };
    measure();
    window.addEventListener('resize', measure);
    const resizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    resizes?.observe(box);
    resizes?.observe(frame);
    return () => {
      window.removeEventListener('resize', measure);
      resizes?.disconnect();
    };
  }, [open, frame]);

  if (node === undefined) return <>{text}</>;
  const onKeyDown = (event: KeyboardEvent<HTMLSpanElement>): void => {
    if (event.key !== 'Escape' || !open) return;
    event.stopPropagation();
    setOpen(false);
    word.current?.focus();
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the word inside is the button; this only takes Escape from it or its tip
    <span className="fy-term" data-fy-term={node.term} onKeyDown={onKeyDown}>
      <button
        aria-controls={open ? tipId : undefined}
        aria-expanded={open}
        className="fy-term__word"
        onClick={() => setOpen(!open)}
        ref={word}
        type="button"
      >
        {text}
      </button>
      {open && frame !== null
        ? createPortal(
            <div
              className="fy-term__tip kt-popover"
              data-card-term-tip={node.term}
              id={tipId}
              ref={tip}
              role="status"
              style={{ left: `${String(place.left)}px`, top: `${String(place.top)}px` }}
            >
              <strong>{node.term}</strong>
              <ShownTextProvider shown={undefined}>
                <WorkProse text={node.meaning} />
              </ShownTextProvider>
              {node.from === undefined ? null : <small className="fy-term__from">{node.from}</small>}
            </div>,
            frame,
          )
        : null}
    </span>
  );
}

/**
 * The glossary as one host inline, made from a task's terms: the pattern, what a match means (the term and its meaning) and
 * the component that draws it. `null` when the task has no usable term. The component is this module's one function, so a
 * new array of the same terms is a new definition that never remounts a term.
 */
export function glossaryInline(terms: readonly ProseTerm[]): (TermInline & InlineDef) | null {
  const made = termMatch(terms);
  if (made === null) return null;
  const { match, kept } = made;
  const parse = (found: RegExpExecArray): ProseTerm => {
    const at = found.findIndex((group, index) => index > 0 && group !== undefined);
    return kept[at - 1] as ProseTerm;
  };
  return { name: TERM_INLINE_NAME, match, parse, Component: GlossaryTerm };
}

/**
 * THE GLOSSARY OF ONE DOCUMENT, AS THE VIEW DRAWS IT: the inlines it is given (the surface's own, plus the glossary when the task
 * has terms) and the read document with this view's own ids and every use of a term made a term node. The terms are read from
 * their content, never their identity, so a task refresh that hands the same terms in a new array draws nothing again. The
 * `epoch` of the nodes is the text read and the glossary: either changing closes a tip that was open.
 */
export function useGlossaryDocument(
  reading: Reading,
  idPrefix: string,
  terms: readonly ProseTerm[] | undefined,
  base: readonly InlineDef[],
) {
  const key = JSON.stringify(terms ?? []);
  const glossary = useMemo(() => glossaryInline(JSON.parse(key) as readonly ProseTerm[]), [key]);
  const inlines = useMemo(() => (glossary === null ? base : [...base, glossary]), [glossary, base]);
  const rich = useMemo(() => {
    if (reading.kind !== 'rich') return null;
    const doc = withIdPrefix(reading.read.doc, reading.prefix, idPrefix);
    return {
      drawable: reading.read.drawable,
      doc: glossary === null ? doc : withTerms(doc, glossary, `${reading.source}\u0000${key}`),
    };
  }, [reading, idPrefix, glossary, key]);
  return { inlines, rich };
}
