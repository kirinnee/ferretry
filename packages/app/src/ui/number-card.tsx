import { type ReactNode, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { coarsePointer } from './lib/coarse-pointer.ts';
import { type NumberFacts, numberCardRows, numberCardSpoken } from './lib/number-card-model.ts';
import { placePopover } from './lib/popover-placement.ts';

/** How long the pointer rests on the number before the card opens: a pass over it opens nothing. */
export const NUMBER_CARD_DELAY_MS = 300;

/**
 * THE SMALL CARD WHEN YOU POINT AT A NUMBER: what it is, where it stands, whether it needs you. Wrap the number a list or a title shows
 * (`<NumberCard facts={...}>#12</NumberCard>`); the card draws no number of its own and touches no list.
 *
 *  - Pointer: opens after a short rest on the number and closes when the pointer leaves.
 *  - Keyboard: the number is a button that does nothing but take the focus (Tab) and the card opens with it; Escape closes it, leaving the focus where it is.
 *  - Screen reader: the facts are read with the number (`aria-describedby`), card open or not.
 *  - A phone (a finger is the main pointer): nothing, the number stands as it is and takes no focus.
 *  - A private thing: its number only, no card (see `numberCardRows`).
 */
export function NumberCard({ facts, children }: { readonly facts: NumberFacts; readonly children: ReactNode }) {
  const rows = numberCardRows(facts);
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{ readonly left: number; readonly top: number } | null>(null);
  const anchor = useRef<HTMLButtonElement>(null);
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
  useEffect(() => cancel, [cancel]);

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

  if (rows === null || coarsePointer()) return <>{children}</>;
  return (
    <button
      aria-describedby={spokenId}
      className="inline-flex cursor-default items-center border-0 bg-transparent p-0 font-[inherit] text-[inherit]"
      data-number-card=""
      onBlur={close}
      onFocus={() => {
        cancel();
        setOpen(true);
      }}
      onMouseEnter={() => {
        cancel();
        timer.current = setTimeout(() => setOpen(true), NUMBER_CARD_DELAY_MS);
      }}
      onMouseLeave={close}
      ref={anchor}
      type="button"
    >
      {children}
      <span className="sr-only" id={spokenId}>
        {numberCardSpoken(rows)}
      </span>
      {open
        ? createPortal(
            <div
              className="kt-popover z-[60] max-w-[16rem] p-panel text-meta"
              data-number-card-popover=""
              id={cardId}
              ref={card}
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
            </div>,
            document.body,
          )
        : null}
    </button>
  );
}
