/**
 * Block kinds and open blocks (work-model.md "Board and scheduling").
 *
 * WHY an open set: the owner wants "a good model, pretty flexible". A kind is just a string a block carries;
 * the built-in list only documents which event frees each well-known kind, so a card can be given a new kind
 * (`legal-review`) without a release. The scheduler never switches on a kind to decide whether a card may
 * run: only `open` and `on` matter. The one exception is OWNER_DECISION_KINDS, which is how the owner's
 * "what do I decide next" list knows which blocks are his.
 */
import type { SchedulerBlock, SchedulerCard } from './types.ts';

/** Built-in kinds and the event that frees each. A block carries its own `freedBy`; this is the default. */
export const BUILT_IN_BLOCK_KINDS: Readonly<Record<string, string>> = {
  'spec-after': 'approved',
  'build-after': 'built',
  'proven-after': 'proven',
  'done-after': 'done',
  'release-after': 'released',
  conflict: 'merged',
  // A task stacked on another's branch (its spec's Repos names that branch): it merges only after the one below (stack.ts).
  'stack-after': 'merged',
  decision: 'owner-decision',
  'owner-action': 'owner-done',
  'someone-else': 'outside-reply',
  event: 'event-fired',
  access: 'access-granted',
  approval: 'approved',
};

/** The event that frees a kind when a block does not say; `null` for a kind that is not built in. */
export function defaultFreedBy(kind: string): string | null {
  return Object.hasOwn(BUILT_IN_BLOCK_KINDS, kind) ? (BUILT_IN_BLOCK_KINDS[kind] ?? null) : null;
}

/** The kinds that wait for the owner himself, and so appear in his ranked decision list. */
const OWNER_DECISION_KINDS: readonly string[] = ['decision', 'approval'];

export function isOwnerDecisionKind(kind: string): boolean {
  return OWNER_DECISION_KINDS.includes(kind);
}

export function isOwnerDecision(block: SchedulerBlock): boolean {
  return isOwnerDecisionKind(block.kind);
}

/** A block that waits for another card (an edge in the dependency graph) rather than for the world. */
export function isCardEdge(block: SchedulerBlock): block is SchedulerBlock & { on: string } {
  return block.on !== null;
}

/** The blocks still in the way. A card with any is never assigned. */
export function openBlocks(card: Pick<SchedulerCard, 'blocks'>): readonly SchedulerBlock[] {
  return card.blocks.filter(block => block.open);
}
