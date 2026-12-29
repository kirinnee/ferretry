import { type ReactNode, type Ref, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { coarsePointer } from './lib/coarse-pointer.ts';
import { type NumberCardRow, type NumberFacts, numberCardRows, numberCardSpoken } from './lib/number-card-model.ts';
import { placePopover } from './lib/popover-placement.ts';

/** How long the pointer rests on the number before the card opens: a pass over it opens nothing. */
export const NUMBER_CARD_DELAY_MS = 300;

/** Whether the element shows a keyboard focus ring now (an engine that cannot say counts as yes: a focus nobody sees is the lesser slip). */
const showsFocusRing = (element: Element): boolean => {
  try {
    return element.matches(':focus-visible');
  } catch {
    return true;
  }
};

/**
 * THE SMALL CARD WHEN YOU POINT AT A NUMBER: what it is, where it stands, whether it needs you. Wrap the number a list or a title shows
 * (`<NumberCard facts={...}>#12</NumberCard>`); the card draws no number of its own and touches no list.
 *
 *  - Pointer: opens after a short rest on the number and closes when the pointer leaves.
 *  - Keyboard: the number is a button that does nothing but take the focus (Tab) and the card opens with it; Escape closes it, leaving the focus where it is.
 *  - Screen reader: the facts are read with the number (`aria-describedby`), card open or not.
 *  - A phone (a finger is the main pointer): nothing, the number stands as it is and takes no focus.
 *  - A private thing: its number only, no card (see `numberCardRows`).
 *
 * `within` is for a number that sits INSIDE a row's own link or button (a button inside a button is not allowed, and a row is not torn apart for
 * a card): the wrapper is then a plain span with no tab stop of its own. The pointer opens it as above; the keyboard opens it when the row's link
 * or button (the span's closest `a, button`) takes a focus ring, and blur or Escape closes it. The facts are read with the row (they are text inside
 * it). Without `within` the number is its own tab stop, for a heading where nothing is nested.
 */
export function NumberCard({
  facts,
  within = false,
  children,
}: {
  readonly facts: NumberFacts;
  readonly within?: boolean;
  readonly children: ReactNode;
}) {
  const rows = numberCardRows(facts);
  const off = rows === null || coarsePointer();
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{ readonly left: number; readonly top: number } | null>(null);
  const anchor = useRef<HTMLElement | null>(null);
  const setAnchor = useCallback((element: HTMLElement | null): void => {
    anchor.current = element;
  }, []);
  const card = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cardId = useId();
  const spokenId = useId();

  const cancel = useCallback((): void => {
    if (timer.current === null) return;
    clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const close = useCallback((): void => {
    cancel();
    setOpen(false);
    setPlace(null);
  }, [cancel]);
  const rest = useCallback((): void => {
    cancel();
    timer.current = setTimeout(() => setOpen(true), NUMBER_CARD_DELAY_MS);
  }, [cancel]);
  const show = useCallback((): void => {
    cancel();
    setOpen(true);
  }, [cancel]);
  useEffect(() => cancel, [cancel]);

  // A number inside a row's own link or button: the pointer on the number, and the focus ring on the row, open it (listeners, because the
  // span is no control of its own and the row is not ours to edit).
  useEffect(() => {
    const span = anchor.current;
    if (!within || off || span === null) return;
    const host = span.closest('a, button');
    const onFocus = (): void => {
      if (host !== null && showsFocusRing(host)) show();
    };
    span.addEventListener('mouseenter', rest);
    span.addEventListener('mouseleave', close);
    host?.addEventListener('focusin', onFocus);
    host?.addEventListener('focusout', close);
    return () => {
      span.removeEventListener('mouseenter', rest);
      span.removeEventListener('mouseleave', close);
      host?.removeEventListener('focusin', onFocus);
      host?.removeEventListener('focusout', close);
    };
  }, [within, off, rest, show, close]);

  // Where it goes: under the number, measured once it is drawn (the same placement the menus use), always inside the window.
  useLayoutEffect(() => {
    const note = card.current;
    const from = anchor.current;
    if (!open || note === null || from === null) return;
    const box = from.getBoundingClientRect();
    const size = note.getBoundingClientRect();
    const put = placePopover(
      box,
      { width: size.width, height: size.height },
      { width: window.innerWidth, height: window.innerHeight },
    );
    setPlace({ left: put.left, top: put.top });
  }, [open]);

  // Escape closes it from anywhere while it is open.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [open, close]);

  if (rows === null || off) return <>{children}</>;
  const popover = open
    ? createPortal(<NumberCardPopover cardId={cardId} place={place} rows={rows} target={card} />, document.body)
    : null;
  if (within) {
    return (
      <span className="inline-flex items-center" data-number-card="" data-number-card-within="" ref={setAnchor}>
        {children}
        <span className="sr-only">{numberCardSpoken(rows)}</span>
        {popover}
      </span>
    );
  }
  return (
    <button
      aria-describedby={spokenId}
      className="inline-flex cursor-default items-center border-0 bg-transparent p-0 font-[inherit] text-[inherit]"
      data-number-card=""
      onBlur={close}
      onFocus={show}
      onMouseEnter={rest}
      onMouseLeave={close}
      ref={setAnchor}
      type="button"
    >
      {children}
      <span className="sr-only" id={spokenId}>
        {numberCardSpoken(rows)}
      </span>
      {popover}
    </button>
  );
}

function NumberCardPopover({
  cardId,
  place,
  rows,
  target,
}: {
  readonly cardId: string;
  readonly place: { readonly left: number; readonly top: number } | null;
  readonly rows: readonly NumberCardRow[];
  readonly target: Ref<HTMLDivElement>;
}) {
  return (
    <div
      className="kt-popover z-[60] max-w-[16rem] p-panel text-meta"
      data-number-card-popover=""
      id={cardId}
      ref={target}
      role="tooltip"
      style={{ position: 'fixed', ...(place === null ? { left: 0, top: -9_999 } : place) }}
    >
      <dl className="m-0 grid gap-1">
        {rows.map(row => (
          <div className="grid gap-0" key={row.label}>
            <dt className="text-muted">{row.label}</dt>
            <dd className="m-0 text-fg">{row.text}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
