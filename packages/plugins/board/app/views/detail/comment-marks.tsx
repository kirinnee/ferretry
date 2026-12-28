/**
 * THE NUMBERS OF THE COMMENTS, each at the line of its words, over the page's right edge: the text is drawn whole and as it is, and nothing in it
 * moves. A comment on the whole page, and one whose words are gone, stands at the page's top.
 */
import { type ReactNode, type RefObject, useEffect, useState } from 'react';
import type { DesignComment } from '../../../contract/index.ts';
import { findWords } from '../../lib/find-words.ts';

interface Mark {
  readonly number: number;
  /** The middle of its line, from the top of the page. */
  readonly top: number;
}
/** Half the circle's height: the first number is seen whole. */
const HIGHEST = 11;
/** Two numbers never lie on one another. */
const APART = 26;

export interface CommentMarksProps {
  /** The box the page is drawn in. */
  readonly text: RefObject<HTMLElement | null>;
  readonly comments: readonly DesignComment[];
  readonly onOpen: (number: number) => void;
  /** Told which comments have lost their words. KEEP IT STABLE. */
  readonly onLost: (numbers: readonly number[]) => void;
}

export function CommentMarks({ text, comments, onOpen, onLost }: CommentMarksProps): ReactNode {
  const [marks, setMarks] = useState<readonly Mark[]>([]);
  // Not a layout effect: this stands inside the box, whose own ref is set after it.
  useEffect(() => {
    const box = text.current;
    if (box === null) return;
    const measure = (): void => {
      const start = box.getBoundingClientRect().top;
      const lost: number[] = [];
      const placed = comments
        .map(({ number, quote, nth }) => {
          const words = quote === undefined ? null : findWords(box, quote, nth);
          if (quote !== undefined && words === null) lost.push(number);
          const line = words?.getClientRects()[0];
          return { number, top: line === undefined ? HIGHEST : Math.max(HIGHEST, line.top + line.height / 2 - start) };
        })
        .toSorted((one, other) => one.top - other.top);
      let free = 0;
      const next = placed.map(mark => {
        const top = Math.max(mark.top, free);
        free = top + APART;
        return { ...mark, top };
      });
      setMarks(before => (JSON.stringify(before) === JSON.stringify(next) ? before : next));
      onLost(lost);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    return () => watch.disconnect();
  }, [text, comments, onLost]);
  return marks.map(({ number, top }) => (
    <button
      aria-label={`Comment ${number}`}
      className="fy-doc-mark"
      data-comment-mark={number}
      data-not-words=""
      key={number}
      onClick={() => onOpen(number)}
      style={{ top }}
      type="button"
    >
      <span className="fy-doc-mark__number">{number}</span>
    </button>
  ));
}
