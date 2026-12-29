import { useEffect, useRef } from 'react';

/** How long an answered card still says what came of it before the window closes by itself. */
export const ANSWERED_STAYS_MS = 3_000;

/** What stands in place of the buttons once an answer was taken: nothing is left that looks as if it could be pressed. */
export const AnswerTaken = ({ words }: { readonly words: string }) => (
  <p className="m-0 min-w-0 break-words text-ui text-muted" data-request-taken="" role="status">
    {words}
  </p>
);

/**
 * Why a press did not go through. On an item the answers stand at the page's bottom and the card's end may lie below them, where a press would seem
 * to do nothing: the words come into sight. Only the box that scrolls moves; `scrollIntoView` would move the page's fixed frame too.
 */
export function AnswerNotice({ words, name }: { readonly words: string; readonly name: string }) {
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const end = line.current?.getBoundingClientRect().bottom ?? 0;
    for (let node = line.current?.parentElement ?? null; node !== null; node = node.parentElement) {
      const overflow = getComputedStyle(node).overflowY;
      if (overflow !== 'auto' && overflow !== 'scroll') continue;
      node.scrollTop += Math.max(0, end - node.getBoundingClientRect().bottom + 12);
      return;
    }
  }, []);
  return (
    <p className="m-0 text-ui text-err" data-answer-notice={name} ref={line} role="alert">
      {words}
    </p>
  );
}
