/**
 * THE TREE OF A SESSION, at question time (docs/insights-query.md, "Packs"). Nothing is stored and nothing is written into an old row:
 * an answer reads the ferrets it already holds, the index's rows (which keep `parent` for good, archived and ended ferrets too)
 * and the registry's live list, and walks `parent` over both. That is what keeps a pack whole after its helpers leave the live list
 * 72 hours after their end (docs/session-archive.md): the rows are still there.
 *
 *   value   `tree`        = the ROOT of the pack: the highest ancestor the answer can read. `sum by (tree)` groups by it.
 *   matcher `{tree=<id>}` = that ferret and everything below it (its own subtree, not the whole pack): see {@link TreeReader.holds}.
 *
 * A parent that is in no row and not in the registry's list still ENDS the chain (it is the root of what is known): a lead whose row was
 * never written, or that is archived, must not cut its helpers into single lines. A cycle or a chain past {@link MAX_TREE_DEPTH} never
 * throws or hangs: the ferret stands for itself. A caller that may not read a parent never gets it as a root ({@link TreeOptions.canSee}).
 */

/** The longest chain walked: the registry's own lineage limit is far lower; this only keeps a corrupt parent link from looping. */
export const MAX_TREE_DEPTH = 200;

/** One ferret as the walk needs it. */
export interface TreeMember {
  readonly id: string;
  /** The ferret that started it; absent or null for a lead. */
  readonly parent?: string | null;
}

export interface TreeOptions {
  /**
   * Whether the reader may name this id as the end of a chain when the id itself is in no row and no list. Absent: any id. A ferret
   * caller passes what it may read, so its own lead never shows as the root of its pack.
   */
  readonly canSee?: (id: string) => boolean;
  /**
   * Whether `ancestor` started `ferret` according to somebody who knows ferrets that are in no row and no list (the lineage index's
   * `mayTouch`): closes the hole of a ferret missing in the MIDDLE of a chain, for the matcher only. The caller has checked it may read
   * `ancestor`.
   */
  readonly touches?: (ancestor: string, ferret: string) => boolean;
}

export interface TreeReader {
  /** The ferret and the ones above it, nearest first, ending at the root; just `[id]` when nothing above it is known. */
  chainOf(id: string): readonly string[];
  /** The root of the pack the ferret belongs to: the highest ancestor the walk reached; the ferret itself when alone. */
  rootOf(id: string): string;
  /** Whether `{tree=<ancestor>}` keeps this ferret: it is `ancestor` or below it, by the chain or by the lineage index. */
  holds(ancestor: string, ferret: string): boolean;
}

/**
 * A reader over the ferrets given. A ferret listed twice keeps the FIRST parent it was listed with, so the registry's live list goes
 * before the index's rows (the registry is the newer word).
 */
export function treeReader(members: Iterable<TreeMember>, options: TreeOptions = {}): TreeReader {
  const parents = new Map<string, string | undefined>();
  for (const member of members) {
    if (parents.has(member.id)) continue;
    const parent = member.parent;
    parents.set(member.id, parent === null || parent === undefined || parent === '' ? undefined : parent);
  }
  // The chain of every ferret whose walk finished, and the ferrets that stand for themselves because the walk met a cycle or ran past
  // the limit. A walk stops at the first ferret whose answer is known and joins it, so a pack of 3,000 rows costs about one step each.
  const chains = new Map<string, readonly string[]>();
  const stuck = new Set<string>();
  const walk = (id: string): readonly string[] | undefined => {
    const path = [id];
    const seen = new Set<string>([id]);
    let at = parents.get(id);
    while (at !== undefined) {
      if (stuck.has(at)) return undefined;
      const known = chains.get(at);
      if (known !== undefined) return path.length + known.length > MAX_TREE_DEPTH ? undefined : [...path, ...known];
      if (seen.has(at) || path.length >= MAX_TREE_DEPTH) return undefined;
      if (!parents.has(at)) {
        // A parent in no row and no list ends the chain as the root, when the reader may name it.
        if (options.canSee === undefined || options.canSee(at)) path.push(at);
        break;
      }
      seen.add(at);
      path.push(at);
      at = parents.get(at);
    }
    return path;
  };
  const chainOf = (id: string): readonly string[] => {
    const found = chains.get(id);
    if (found !== undefined) return found;
    if (stuck.has(id)) return [id];
    const made = walk(id);
    if (made === undefined) {
      stuck.add(id);
      return [id];
    }
    chains.set(id, made);
    return made;
  };
  return {
    chainOf,
    rootOf: id => chainOf(id).at(-1) ?? id,
    holds: (ancestor, ferret) => chainOf(ferret).includes(ancestor) || (options.touches?.(ancestor, ferret) ?? false),
  };
}
