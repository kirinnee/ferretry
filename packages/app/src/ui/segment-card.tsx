/**
 * ONE SMALL NAMED CARD: a quiet name with its sign, and under it the words, on the ground of the segment's colour role (`segments.tsx`). It is
 * the look the parts of an agenda item have, as a part any page can use: it decides nothing about what stands in it.
 *
 * With `lines` it stays short: longer words end in a fade after that many lines, and one press shows the rest. Words that fit have no button.
 */
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { type SegmentId, SegmentSign, segmentById } from './segments.tsx';

export interface SegmentCardProps {
  /** Whose colour and sign it wears. */
  readonly segment: SegmentId;
  readonly label: string;
  /** How many lines of its words show before "Show all"; absent: all of them. */
  readonly lines?: number;
  readonly children: ReactNode;
}

function Folded({
  lines,
  label,
  children,
}: {
  readonly lines: number;
  readonly label: string;
  readonly children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const words = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const measure = (): void => {
    const [outer, inner] = [box.current, words.current];
    if (outer === null || inner === null || open) return;
    setLong(inner.offsetHeight > outer.clientHeight + 1);
  };
  const latest = useRef(measure);
  latest.current = measure;
  useLayoutEffect(() => latest.current());
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined' || words.current === null) return;
    const observer = new ResizeObserver(() => latest.current());
    observer.observe(words.current);
    return () => observer.disconnect();
  }, []);
  return (
    <>
      <div
        className="kt-seg-card__fold"
        data-long={long && !open ? '' : undefined}
        data-open={open ? '' : undefined}
        ref={box}
        style={{ '--lines': lines } as Record<string, unknown>}
      >
        <div ref={words}>{children}</div>
      </div>
      {long ? (
        <button
          aria-expanded={open}
          aria-label={`${open ? 'Show less' : 'Show all'}: ${label}`}
          className="kt-seg-card__more"
          onClick={() => setOpen(!open)}
          type="button"
        >
          {open ? 'Show less' : 'Show all'}
        </button>
      ) : null}
    </>
  );
}

export function SegmentCard({ segment, label, lines, children }: SegmentCardProps): ReactNode {
  const name = useId();
  return (
    <section aria-labelledby={name} className="kt-seg-card" data-seg={segment}>
      <h3 className="kt-seg-card__label" id={name}>
        <SegmentSign segment={segmentById(segment)} />
        {label}
      </h3>
      <div className="kt-seg-card__words">
        {lines === undefined ? (
          children
        ) : (
          <Folded label={label} lines={lines}>
            {children}
          </Folded>
        )}
      </div>
    </section>
  );
}
