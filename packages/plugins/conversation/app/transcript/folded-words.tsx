import { type ReactNode, type RefObject, useEffect, useId, useRef, useState } from 'react';
import { pressIsElsewhere } from '../chat/press-elsewhere.ts';

/** What of a message is cut at rest: its words, never the files under them (chat.css). */
const WORDS = '.fy-peer-body, .fy-sent-body, .fy-handoff-text';

/** Less than this over the room is no line: rounding, or the foot of a letter. */
const SLACK_PX = 4;

/**
 * Whether the words are higher than the lines they have at rest. Asked of the browser once it has laid the page out, and again when the words or the
 * width change, never while a row is drawn. Opened, they have all the room they want, so what was true at rest stays true.
 */
const useMoreThanFits = (box: RefObject<HTMLElement | null>, open: boolean): boolean => {
  const [more, setMore] = useState(false);
  useEffect(() => {
    const element = box.current;
    if (open || element === null || typeof ResizeObserver === 'undefined') return undefined;
    const words = (): readonly HTMLElement[] => [...element.querySelectorAll<HTMLElement>(WORDS)];
    const sizes = new ResizeObserver(() =>
      setMore(words().some(each => each.scrollHeight > each.clientHeight + SLACK_PX)),
    );
    // The room stays as high as it is when the words in it grow, so it is the parts of the words that are watched: the reader brings them later.
    const watch = (): void => {
      sizes.disconnect();
      sizes.observe(element);
      for (const part of words().flatMap(each => [...each.children])) sizes.observe(part);
    };
    watch();
    const parts = new MutationObserver(watch);
    parts.observe(element, { childList: true, subtree: true });
    return () => {
      parts.disconnect();
      sizes.disconnect();
    };
  }, [box, open]);
  return more;
};

/**
 * THE WORDS OF A MESSAGE THAT IS NOT THE PERSON'S: two lines at rest for a ferret's and for one this ferret sent, eight for a script's. Where there are
 * more, a plain "Show more" stands beneath; nothing is cut with dots. A press on the words opens the rest too and a second press closes it, unless it
 * is a link's or ends a selection.
 */
export function FoldedWords({
  className = 'fy-peer-text',
  lines = 2,
  opened,
  children,
}: {
  readonly className?: string;
  readonly lines?: 2 | 8;
  /** What stands under the words once they are open. With it the key is there for the keyboard and a screen reader also when the words fit. */
  readonly opened?: ReactNode;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  const more = useMoreThanFits(box, open);
  const id = useId();
  const toggle = (): void => setOpen(current => !current);
  return (
    <>
      {/* biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: the keyboard and a screen reader have the key beneath */}
      <div
        className={className}
        data-lines={lines}
        data-more={more && !open ? '' : undefined}
        data-open={open ? '' : undefined}
        id={id}
        onClick={event => {
          if (!pressIsElsewhere(event, open)) toggle();
        }}
        ref={box}
      >
        {children}
      </div>
      {more || open || opened !== undefined ? (
        <button
          aria-controls={id}
          aria-expanded={open}
          className="fy-peer-more"
          data-peer-more={more ? 'shown' : ''}
          onClick={toggle}
          type="button"
        >
          {open ? 'Show less' : 'Show more'}
        </button>
      ) : null}
      {open ? opened : null}
    </>
  );
}
