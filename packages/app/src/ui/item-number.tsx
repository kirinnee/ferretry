import './item-number.css';

/** What an item with a number is. It chooses nothing drawn today; the hover card (round 18, point 8) reads it. */
export type ItemNumberKind = 'task' | 'ask' | 'topic';

/**
 * THE SMALL PALE NUMBER BESIDE A TITLE (`&F12`, `^A3`, `#T7`): the one way a task, an agenda item or a topic shows its number in a
 * list and over a page. The caller passes the text the contract spells (`formatTaskRef`, `askReference`, `topicReference`), so the
 * sigil is never written here. It is small and pale, takes no press of its own, and keeps its place when the title is long: the
 * number never wraps and never shrinks, the title yields.
 */
export function ItemNumber({
  kind,
  text,
  className,
}: {
  readonly kind: ItemNumberKind;
  readonly text: string;
  readonly className?: string;
}) {
  return (
    <span
      className={className === undefined ? 'fy-item-number' : `fy-item-number ${className}`}
      data-item-number={kind}
    >
      {text}
    </span>
  );
}
