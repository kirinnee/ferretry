import { NumberCard } from './number-card.tsx';
import type { NumberFacts, NumberKind } from './lib/number-card-model.ts';
import './item-number.css';

/** What an item with a number is. */
export type ItemNumberKind = 'task' | 'ask' | 'topic';

/** What the small card says of a number: where it stands and whether it needs the person (what it is, the kind says). */
export type ItemNumberFacts = Omit<NumberFacts, 'kind'>;

const CARD_KIND: Readonly<Record<ItemNumberKind, NumberKind>> = { task: 'task', ask: 'item', topic: 'topic' };

/**
 * THE SMALL PALE NUMBER BESIDE A TITLE (`&F12`, `^A3`, `#T7`): the one way a task, an agenda item or a topic shows its number in a
 * list and over a page. The caller passes the text the contract spells (`formatTaskRef`, `askReference`, `topicReference`), so the
 * sigil is never written here. It is small and pale and keeps its place when the title is long: the number never wraps and never
 * shrinks, the title yields.
 *
 * With `facts` the number carries the small card (`NumberCard`: what it is, where it stands, whether it needs you). `within` says the
 * number sits INSIDE the row's own link or button: then it has no tab stop of its own and the row's focus opens the card.
 */
export function ItemNumber({
  kind,
  text,
  className,
  facts,
  within = false,
}: {
  readonly kind: ItemNumberKind;
  readonly text: string;
  readonly className?: string;
  readonly facts?: ItemNumberFacts;
  readonly within?: boolean;
}) {
  const number = (
    <span
      className={className === undefined ? 'fy-item-number' : `fy-item-number ${className}`}
      data-item-number={kind}
    >
      {text}
    </span>
  );
  if (facts === undefined) return number;
  return (
    <NumberCard facts={{ ...facts, kind: CARD_KIND[kind] }} within={within}>
      {number}
    </NumberCard>
  );
}
