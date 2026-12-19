/**
 * Effective priority (work-model.md: "inherited from parent/topic unless set; emergency is above urgent").
 *
 * WHY derived at read time, never stored: a child follows its parent when the parent is re-prioritised, and
 * there is no copy to drift. A card's own `priority` wins; `null` means "ask the parent"; the top of the
 * tree defaults to `normal`. An emergency flag on the card OR any ancestor makes it an emergency, because the
 * first child of an emergency is its mitigation and must not queue behind ordinary work.
 */
import type { CardId, EffectivePriority, SchedulerCard } from './types.ts';

/** Higher is more important. The numbers are ranks, not weights; see PRIORITY_WEIGHT for weighting. */
export const PRIORITY_RANK: Readonly<Record<EffectivePriority, number>> = {
  low: 0,
  normal: 1,
  high: 2,
  urgent: 3,
  emergency: 4,
};

/** How much a card counts for when ranking what a decision frees: each step up counts double. */
export const PRIORITY_WEIGHT: Readonly<Record<EffectivePriority, number>> = {
  low: 1,
  normal: 2,
  high: 4,
  urgent: 8,
  emergency: 16,
};

export type CardIndex = ReadonlyMap<CardId, SchedulerCard>;

export function indexCards(cards: readonly SchedulerCard[]): CardIndex {
  return new Map(cards.map(card => [card.id, card]));
}

/**
 * The priority a card is scheduled at. Walks up the parent chain; a loop or a missing parent ends the
 * walk with the default, so a corrupt tree degrades to `normal` and never hangs.
 */
export function effectivePriority(card: SchedulerCard, index: CardIndex): EffectivePriority {
  const seen = new Set<CardId>();
  let inherited: EffectivePriority | null = null;
  let current: SchedulerCard | undefined = card;
  while (current !== undefined && !seen.has(current.id)) {
    if (current.emergency) return 'emergency';
    seen.add(current.id);
    inherited ??= current.priority;
    current = current.parent === null ? undefined : index.get(current.parent);
  }
  return inherited ?? 'normal';
}
