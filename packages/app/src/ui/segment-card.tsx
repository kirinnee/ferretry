/**
 * ONE SMALL NAMED CARD: a quiet name with its sign, and under it the words, on the ground of the segment's colour role (`segments.tsx`). It is
 * the look the parts of an agenda item have, as a part any page can use: it decides nothing about what stands in it.
 *
 * With `short` it shows two lines of its words where it is wide and three where it is narrow (its own width, not the screen's), and "More" opens the
 * rest: nothing is cut without it. Words that fit have no button.
 */
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { type SegmentId, SegmentSign, segmentById } from './segments.tsx';

export interface SegmentCardProps {
  /** Whose colour and sign it wears. */
  readonly segment: SegmentId;
  readonly label: string;
  /** A quiet word beside the label, outside the fold, so it is always whole: who said it, when. */
  readonly note?: ReactNode;
  /** Only its first lines, the rest behind "More"; absent: all of its words. */
  readonly short?: boolean;
  readonly children: ReactNode;
}

function Folded({ label, children }: { readonly label: string; readonly children: ReactNode }) {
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
      >
        <div ref={words}>{children}</div>
      </div>
      {long ? (
        <button
          aria-expanded={open}
          aria-label={`${open ? 'Less' : 'More'}: ${label}`}
          className="kt-seg-card__more"
          onClick={() => setOpen(!open)}
          type="button"
        >
          {open ? 'Less' : 'More'}
        </button>
      ) : null}
    </>
  );
}

export function SegmentCard({ segment, label, note, short = false, children }: SegmentCardProps): ReactNode {
  const name = useId();
  return (
    <section aria-labelledby={name} className="kt-seg-card" data-seg={segment}>
      <div className="kt-seg-card__box">
        <div className="kt-seg-card__head">
          <h3 className="kt-seg-card__label" id={name}>
            <SegmentSign segment={segmentById(segment)} />
            {label}
          </h3>
          {note === undefined ? null : <div className="kt-seg-card__note">{note}</div>}
        </div>
        <div className="kt-seg-card__words">{short ? <Folded label={label}>{children}</Folded> : children}</div>
      </div>
    </section>
  );
}
