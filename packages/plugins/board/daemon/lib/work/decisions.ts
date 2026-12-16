/**
 * The owner's decisions, ranked by what they free (work-model.md: "ranked by what they unblock (count of cards
 * freed, weighted by priority)").
 *
 * WHY: the owner's time is the scarcest thing on the board. The list he sees first should be the answer that
 * gets the most work moving, not the oldest question.
 *
 * What a decision frees: every unfinished card it blocks, and every unfinished card that waits for any of
 * those (transitively). That is the work that cannot start until he answers. It is deliberately optimistic
 * (a card with a second block of another kind is also counted): the point is a stable ranking, and the board
 * shows each card's remaining blocks anyway.
 *
 * Two blocks are the same decision when they name the same card to wait on (`on` non-null: one decision card
 * gating several cards); a block with `on: null` is its own decision, one per card and kind.
 */
import { isOwnerDecision } from './blocks.ts';
import { isFinished } from './finished.ts';
import { transitiveDependents, waitedOnBy } from './graph.ts';
import { effectivePriority, indexCards, PRIORITY_WEIGHT } from './priority.ts';
import type { CardId, SchedulerCard } from './types.ts';

export interface RankedDecision {
  /** Stable identity of the decision: the card it waits on, else `<card>:<kind>`. */
  readonly key: string;
  readonly kind: string;
  /** The cards whose own block this decision is, in id order. */
  readonly blockedCards: readonly CardId[];
  /** Every card that cannot move until it is answered, in id order (includes `blockedCards`). */
  readonly frees: readonly CardId[];
  /** Sum of the priority weight of every freed card. */
  readonly weight: number;
}

const byId = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Highest weight first, then most cards, then the oldest blocked card, then key. Same input, same order. */
export function rankOwnerDecisions(cards: readonly SchedulerCard[]): readonly RankedDecision[] {
  const index = indexCards(cards);
  const dependents = waitedOnBy(cards);
  const groups = new Map<string, { kind: string; blocked: CardId[] }>();
  for (const card of cards) {
    if (isFinished(card)) continue;
    for (const block of card.blocks) {
      if (!block.open || !isOwnerDecision(block)) continue;
      const key = block.on ?? `${card.id}:${block.kind}`;
      const group = groups.get(key) ?? { kind: block.kind, blocked: [] };
      if (!group.blocked.includes(card.id)) group.blocked.push(card.id);
      groups.set(key, group);
    }
  }
  const oldest = (ids: readonly CardId[]): string =>
    ids.map(id => index.get(id)?.createdAt ?? '').reduce((a, b) => (a <= b ? a : b));
  const ranked = [...groups].map(([key, group]) => {
    const blockedCards = [...group.blocked].sort(byId);
    const reach = new Set<CardId>(blockedCards);
    for (const id of blockedCards) for (const behind of transitiveDependents(dependents, id)) reach.add(behind);
    const frees = [...reach].filter(id => !isFinished(index.get(id) as SchedulerCard)).sort(byId);
    const weight = frees.reduce(
      (sum, id) => sum + PRIORITY_WEIGHT[effectivePriority(index.get(id) as SchedulerCard, index)],
      0,
    );
    return { key, kind: group.kind, blockedCards, frees, weight, since: oldest(blockedCards) };
  });
  ranked.sort(
    (a, b) =>
      b.weight - a.weight ||
      b.frees.length - a.frees.length ||
      (a.since < b.since ? -1 : a.since > b.since ? 1 : 0) ||
      byId(a.key, b.key),
  );
  return ranked.map(({ since: _since, ...decision }) => decision);
}
