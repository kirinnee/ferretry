/**
 * A TEXT THAT IS ALLOWED ONLY AFTER ITS END WAS IN SIGHT. A request that lets something through (a long command, a long file, a prompt) is
 * shown whole in a box that scrolls, and says by `onRead` when the person has seen its end: at once when everything fits, else when they
 * scrolled there. Once read it stays read (a later resize or a shorter box never takes it back) unless the CONTENT grows afterwards, but read belongs to ONE text: each text gets a NEW box
 * (keyed by the text), so when the ferret asks again, or the same place shows the next card, the new text begins at its top and is not read
 * until its own end was in sight. A box out of sight (another tab in front,
 * zero height) says nothing until it is shown. No yes may be pressed before `onRead(true)`; a no never waits.
 */
import { type ReactNode, useCallback, useLayoutEffect, useRef } from 'react';

/** Pixels: a scroll position is a broken number on some screens, so "at the end" is the last few. */
const END_NEAR = 4;

export function ReadToEnd(props: {
  readonly text: string;
  /** The box's name for a screen reader. */
  readonly label?: string;
  readonly onRead: (isRead: boolean) => void;
  /** How the text is drawn (Markdown, say), when plain letters are not how it reads; `text` is still what must be read and what keys the box. */
  readonly children?: ReactNode;
}) {
  return <ReadBox key={props.text} {...props} />;
}

function ReadBox({
  text,
  label = 'The whole text',
  onRead,
  children,
}: {
  readonly text: string;
  /** The box's name for a screen reader. */
  readonly label?: string;
  readonly onRead: (isRead: boolean) => void;
  readonly children?: ReactNode;
}) {
  const box = useRef<HTMLElement>(null);
  const wasRead = useRef(false);
  /** How tall the content was when it was read: content that grows after that (a part that loads, a picture, a block that colours itself) is not read. */
  const readHeight = useRef(0);
  const look = useCallback((): void => {
    const element = box.current;
    if (element === null) return;
    const grew = wasRead.current && element.scrollHeight > readHeight.current + END_NEAR;
    if (wasRead.current && !grew) return;
    const isAtEnd = element.scrollTop + element.clientHeight >= element.scrollHeight - END_NEAR;
    wasRead.current = isAtEnd && element.clientHeight > 0;
    readHeight.current = wasRead.current ? element.scrollHeight : 0;
    onRead(wasRead.current);
  }, [onRead]);
  useLayoutEffect(() => {
    look();
    const element = box.current;
    if (element === null) return undefined;
    // The box keeps its size while its content grows (it is capped and scrolls), so the size alone says nothing: watch the content too.
    const sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(look);
    sizes?.observe(element);
    const changes = typeof MutationObserver === 'undefined' ? undefined : new MutationObserver(look);
    changes?.observe(element, { childList: true, subtree: true, characterData: true });
    element.addEventListener('load', look, true);
    return () => {
      sizes?.disconnect();
      changes?.disconnect();
      element.removeEventListener('load', look, true);
    };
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
      {children ?? text}
    </section>
  );
}
