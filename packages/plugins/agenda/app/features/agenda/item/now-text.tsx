/**
 * WHAT "NOW" SAYS ABOVE THE QUESTION. A text of today is short and stands whole. One that was stored before the limit can be pages long: it shows its first ten
 * lines and "Show all", so the question and its answers are in reach. No word is cut: the rest is one press away, and a text a few lines longer stands whole.
 * A merge box in it is never folded away, nor half of one.
 */
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { WorkProse } from '../../../shell.ts';
import { useMergeCardsHere } from '../merge-cards-here.tsx';
import './now-text.css';

/** Folded from this many lines on; what is folded shows ten (`now-text.css`). */
const FOLDS_FROM = 14;

export function NowText({
  docKey,
  text,
  whole: wholeAsked,
}: {
  readonly docKey: string;
  readonly text: string;
  /** Never folded: a press under it allows something, or nothing stands under it. */
  readonly whole: boolean;
}) {
  const cards = useMergeCardsHere();
  const whole = wholeAsked || (cards.mergeCards === true && text.includes('%merge:'));
  const body = useId();
  const box = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: other words are measured again
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null || whole) return;
    const measure = (): void => {
      const line = Number.parseFloat(getComputedStyle(element).lineHeight);
      setLong(element.scrollHeight > FOLDS_FROM * (Number.isNaN(line) ? 24 : line));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (element.firstElementChild !== null) observer.observe(element.firstElementChild);
    return () => observer.disconnect();
  }, [text, whole]);
  const folds = long && !whole;
  return (
    <div data-ask-part="now">
      <div className="fy-now-text" data-folded={folds && !open ? '' : undefined} id={body} ref={box}>
        <WorkProse docKey={docKey} text={text} {...cards} />
      </div>
      {folds ? (
        <button
          aria-controls={body}
          aria-expanded={open}
          className="fy-ask-part__more"
          data-now-all=""
          onClick={() => setOpen(!open)}
          type="button"
        >
          {open ? 'Show less' : 'Show all'}
        </button>
      ) : null}
    </div>
  );
}
