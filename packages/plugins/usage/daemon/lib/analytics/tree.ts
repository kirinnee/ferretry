/**
 * THE TREE OF A SESSION, at question time (docs/insights-query.md, "tree"). Nothing is stored and nothing is written into an old row:
 * an answer reads the ferrets it already holds, the index's rows (which keep `parent` for good, archived and ended ferrets too)
 * and the registry's live list, and walks `parent` over both. That is what keeps a pack whole after its helpers leave the live list
 * 72 hours after their end (docs/session-archive.md): the rows are still there.
 *
 *   value  `tree`        = the ROOT of the pack: the highest ancestor the answer can read. `sum by (tree)` groups by it.
 *   matcher `{tree=<id>}` = that ferret and everything below it (its own subtree, not the whole pack): <id> is in the ferret's chain.
 *
 * A chain is bounded ({@link MAX_TREE_DEPTH}); a cycle or a chain past the bound, an id nobody listed and a parent nobody listed all
 * end the walk without a throw: the ferret stands for the part of the chain that is known (a cycle or a runaway chain: for itself).
 * The walk goes only through ids in the set it was given, so a caller that was handed only what it may read never sees a root above it.
 */

/** The longest chain walked: the registry's own lineage limit is far lower; this only keeps a corrupt parent link from looping. */
export const MAX_TREE_DEPTH = 200;

/** One ferret as the walk needs it. */
export interface TreeMember {
  readonly id: string;
  /** The ferret that started it; absent or null for a lead. */
  readonly parent?: string | null;
}

export interface TreeReader {
  /** The ferret and the ones above it, nearest first, ending at the root; just `[id]` when nothing above it is known. */
  chainOf(id: string): readonly string[];
  /** The root of the pack the ferret belongs to: the highest ancestor in the set; the ferret itself when alone. */
  rootOf(id: string): string;
}

/**
 * A reader over the ferrets given. A ferret listed twice keeps the FIRST parent it was listed with, so the registry's live list goes
 * before the index's rows (the registry is the newer word). Parents that are not themselves listed are ignored.
 */
export function treeReader(members: Iterable<TreeMember>): TreeReader {
  const parents = new Map<string, string | undefined>();
  for (const member of members) {
    if (parents.has(member.id)) continue;
    parents.set(
      member.id,
      member.parent === null || member.parent === undefined || member.parent === '' ? undefined : member.parent,
    );
  }
  const chains = new Map<string, readonly string[]>();
  const walk = (id: string): readonly string[] => {
    const chain = [id];
    const seen = new Set<string>([id]);
    for (let at = parents.get(id); at !== undefined && parents.has(at); at = parents.get(at)) {
      // A cycle or a runaway chain: no throw and no hang, the ferret stands for itself.
      if (seen.has(at) || chain.length >= MAX_TREE_DEPTH) return [id];
      seen.add(at);
      chain.push(at);
    }
    return chain;
  };
  const chainOf = (id: string): readonly string[] => {
    const found = chains.get(id);
    if (found !== undefined) return found;
    const made = walk(id);
    chains.set(id, made);
    return made;
  };
  return { chainOf, rootOf: id => chainOf(id).at(-1) ?? id };
}
