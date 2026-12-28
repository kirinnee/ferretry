/**
 * A TEXT THAT IS ALLOWED ONLY AFTER ITS END WAS IN SIGHT. A request that lets something through (a long command, a long file, a prompt) is
 * shown whole in a box that scrolls, and says by `onRead` when the person has seen its end: at once when everything fits, else when they
 * scrolled there. Once read it stays read (a later resize or a shorter box never takes it back), but read belongs to ONE text: when the text changes
 * (the ferret asks again, the same box shows the next card) it is not read until its own end was in sight. A box out of sight (another tab in front,
 * zero height) says nothing until it is shown. No yes may be pressed before `onRead(true)`; a no never waits.
 */
import { useCallback, useLayoutEffect, useRef } from 'react';

/** Pixels: a scroll position is a broken number on some screens, so "at the end" is the last few. */
const END_NEAR = 4;

export function ReadToEnd({
  text,
  label = 'The whole text',
  onRead,
}: {
  readonly text: string;
  /** The box's name for a screen reader. */
  readonly label?: string;
  readonly onRead: (isRead: boolean) => void;
}) {
  const box = useRef<HTMLElement>(null);
  const wasRead = useRef(false);
  const readText = useRef(text);
  const look = useCallback((): void => {
    const element = box.current;
    if (readText.current !== text) {
      readText.current = text;
      wasRead.current = false;
    }
    if (element === null || wasRead.current) return;
    const isAtEnd = element.scrollTop + element.clientHeight >= element.scrollHeight - END_NEAR;
    wasRead.current = isAtEnd && element.clientHeight > 0;
    onRead(wasRead.current);
  }, [onRead, text]);
  useLayoutEffect(() => {
    look();
    const element = box.current;
    if (element === null || typeof ResizeObserver === 'undefined') return undefined;
    const sizes = new ResizeObserver(look);
    sizes.observe(element);
    return () => sizes.disconnect();
  }, [look]);
  return (
    <section
      aria-label={label}
      className="m-0 max-h-64 min-w-0 overflow-auto whitespace-pre-wrap break-words rounded-control border border-border bg-surface-2 p-2 font-mono text-cell leading-base text-fg"
      data-read-to-end=""
      onScroll={look}
      ref={box}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a box that scrolls is reached with the keyboard too
      tabIndex={0}
    >
      {text}
    </section>
  );
}
