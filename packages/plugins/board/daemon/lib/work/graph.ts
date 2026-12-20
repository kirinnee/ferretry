/**
 * The dependency graph between cards: ordering, cycle refusal, and "how much hangs behind this card".
 *
 * WHY only OPEN card-to-card blocks form edges: a freed block is history, and a block on the world
 * (a decision, a date) is not a card. An edge reads "`card` waits for `on`". A cycle can never be freed, so
 * a write that would create one is refused (`wouldCycle`) and shown, rather than discovered later as work
 * that silently never starts.
 */
import { isCardEdge } from './blocks.ts';
import type { CardId, SchedulerBlock, SchedulerCard } from './types.ts';

/** `card` waits for `on`. */
export interface Edge {
  readonly card: CardId;
  readonly on: CardId;
}

const byId = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The cards one set of blocks waits for (open card blocks on cards that exist), each once, in id order. */
export function blockTargets(blocks: readonly SchedulerBlock[], exists: (id: CardId) => boolean): readonly CardId[] {
  const targets = new Set<CardId>();
  for (const block of blocks) {
    if (block.open && isCardEdge(block) && exists(block.on)) targets.add(block.on);
  }
  return [...targets].sort(byId);
}

/** For each card, the cards it waits for (open card blocks on cards that exist), in id order. */
function waitsFor(cards: readonly SchedulerCard[]): ReadonlyMap<CardId, readonly CardId[]> {
  const known = new Set(cards.map(card => card.id));
  const result = new Map<CardId, readonly CardId[]>();
  for (const card of cards)
    result.set(
      card.id,
      blockTargets(card.blocks, id => known.has(id)),
    );
  return result;
}

/** The reverse: for each card, the cards that wait for it directly, in id order. */
export function waitedOnBy(cards: readonly SchedulerCard[]): ReadonlyMap<CardId, readonly CardId[]> {
  const result = new Map<CardId, CardId[]>(cards.map(card => [card.id, []]));
  for (const [card, targets] of waitsFor(cards)) {
    for (const on of targets) result.get(on)?.push(card);
  }
  for (const list of result.values()) list.sort(byId);
  return result;
}

export type TopologicalOrder =
  | { readonly ok: true; readonly order: readonly CardId[] }
  | { readonly ok: false; readonly cycle: readonly CardId[] };

/**
 * Cards in an order where every card comes after the cards it waits for (Kahn's algorithm, ties by id so the
 * answer is the same every time). A graph with a cycle has no such order: the answer is the cards that sit
 * on or behind a cycle, in id order.
 */
export function topologicalOrder(cards: readonly SchedulerCard[]): TopologicalOrder {
  const waits = waitsFor(cards);
  const dependents = waitedOnBy(cards);
  const remaining = new Map<CardId, number>([...waits].map(([id, targets]) => [id, targets.length]));
  const ready = [...remaining]
    .filter(([, n]) => n === 0)
    .map(([id]) => id)
    .sort(byId);
  const order: CardId[] = [];
  while (ready.length > 0) {
    const next = ready.shift() as CardId;
    order.push(next);
    for (const dependent of dependents.get(next) ?? []) {
      const left = (remaining.get(dependent) ?? 0) - 1;
      remaining.set(dependent, left);
      if (left === 0) {
        ready.push(dependent);
        ready.sort(byId);
      }
    }
  }
  if (order.length === cards.length) return { ok: true, order };
  const placed = new Set(order);
  return {
    ok: false,
    cycle: cards
      .map(card => card.id)
      .filter(id => !placed.has(id))
      .sort(byId),
  };
}

/**
 * Whether adding `edge` (`edge.card` will wait for `edge.on`) would close a loop. Returns the loop as a path
 * that starts and ends on `edge.card` (`a -> b -> a` is `[a, b, a]`) so the refusal can show it, or `null`
 * when the edge is safe. An edge from a card to itself is the shortest loop.
 */
export function wouldCycle(cards: readonly SchedulerCard[], edge: Edge): readonly CardId[] | null {
  const waits = waitsFor(cards);
  return wouldCycleOver(card => waits.get(card) ?? [], edge);
}

/**
 * {@link wouldCycle} over a LAZY graph: `waitsOf` answers "the cards this one waits for, in id order" only for the cards the walk
 * actually reaches, so a check never builds the whole board. The same walk, so the same shortest loop.
 */
export function wouldCycleOver(waitsOf: (card: CardId) => readonly CardId[], edge: Edge): readonly CardId[] | null {
  if (edge.card === edge.on) return [edge.card, edge.card];
  // Is `edge.card` reachable by following "waits for" from `edge.on`? Then the new edge closes the loop.
  const parent = new Map<CardId, CardId>();
  const seen = new Set<CardId>([edge.on]);
  const queue: CardId[] = [edge.on];
  while (queue.length > 0) {
    const current = queue.shift() as CardId;
    for (const next of waitsOf(current)) {
      if (seen.has(next)) continue;
      seen.add(next);
      parent.set(next, current);
      if (next === edge.card) return [edge.card, ...pathBack(parent, edge.card, edge.on)];
      queue.push(next);
    }
  }
  return null;
}

/** `to` back to `from` through the BFS parents, returned from `from` forward and ending on `to`. */
function pathBack(parent: ReadonlyMap<CardId, CardId>, to: CardId, from: CardId): readonly CardId[] {
  const reversed: CardId[] = [];
  for (let at: CardId | undefined = to; at !== undefined && at !== from; at = parent.get(at)) reversed.push(at);
  return [from, ...reversed.reverse()];
}

/**
 * Every card that waits, directly or through other cards, for `id`: what hangs behind it. Cycle-safe and in
 * id order. `id` itself is never in the answer.
 */
export function transitiveDependents(
  dependents: ReadonlyMap<CardId, readonly CardId[]>,
  id: CardId,
): readonly CardId[] {
  const seen = new Set<CardId>();
  const stack = [...(dependents.get(id) ?? [])];
  while (stack.length > 0) {
    const next = stack.pop() as CardId;
    if (next === id || seen.has(next)) continue;
    seen.add(next);
    stack.push(...(dependents.get(next) ?? []));
  }
  return [...seen].sort(byId);
}
