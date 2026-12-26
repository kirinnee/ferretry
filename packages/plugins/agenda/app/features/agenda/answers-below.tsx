/**
 * THE JUMP TO THE ANSWER of a long item (2026-12-26): while its answers are below what is on screen, a small line under the head says how many
 * and goes there. It hangs over the words and takes no room, so nothing moves when it comes or goes, and it is gone once the answers are seen.
 */
import { ArrowDown } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { belowWords } from '../../lib/below-words.ts';
import { Button } from '../../shell.ts';

const answersOf = (sheet: Element | null | undefined): HTMLElement[] => [
  ...(sheet?.querySelectorAll<HTMLElement>('.fy-ask-choice, .fy-item__main') ?? []),
];
/** Those of which less than half is on screen, under the sheet's lower edge. */
const belowOf = (sheet: Element, answers: readonly HTMLElement[]): HTMLElement[] => {
  const edge = sheet.getBoundingClientRect().bottom;
  return answers.filter(answer => {
    const { top, height } = answer.getBoundingClientRect();
    return top + height / 2 > edge;
  });
};

export function AnswersBelow() {
  const place = useRef<HTMLDivElement | null>(null);
  const [words, setWords] = useState<string | undefined>(undefined);
  useEffect(() => {
    const sheet = place.current?.closest('.fy-ask-sheet');
    if (sheet === null || sheet === undefined) return undefined;
    const measure = (): void => {
      const answers = answersOf(sheet);
      setWords(belowWords(belowOf(sheet, answers).length, answers.length));
    };
    measure();
    sheet.addEventListener('scroll', measure, { passive: true });
    // The words and the answers arrive after the head, and the screen is turned: each changes one of these two sizes.
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : undefined;
    observer?.observe(sheet);
    const parts = sheet.querySelector('.fy-ask-parts');
    if (parts !== null) observer?.observe(parts);
    return () => {
      sheet.removeEventListener('scroll', measure);
      observer?.disconnect();
    };
  }, []);
  const jump = (): void => {
    const sheet = place.current?.closest('.fy-ask-sheet');
    if (sheet === null || sheet === undefined) return;
    const answers = answersOf(sheet);
    const below = belowOf(sheet, answers);
    const last = below.at(-1);
    if (last === undefined) return;
    const box = last.closest<HTMLElement>('[data-ask-answer]') ?? last.parentElement ?? last;
    // All of them are below: the whole question comes up. Some are seen: only the rest does.
    (below.length === answers.length ? box : last).scrollIntoView?.({ block: 'nearest' });
    // This line goes away under the finger: the keyboard goes on at the answers, never ON one, so a stray Space answers nothing.
    box.tabIndex = -1;
    box.focus({ preventScroll: true });
  };
  return (
    <div className="fy-ask-below" ref={place}>
      {words === undefined ? null : (
        <Button
          data-ask-below=""
          icon={<ArrowDown aria-hidden="true" size={15} />}
          onClick={jump}
          size="sm"
          type="button"
          variant="outline"
        >
          {words}
        </Button>
      )}
    </div>
  );
}
