/**
 * OTHER WATCHERS' ROWS ON THE ONE "STUCK WORK" ITEM. The item is one standing raise with ONE writer (`stuck-sweep.ts`), because two
 * writers of one item would rewrite each other's rows at every look. A watcher that finds a thing nobody above can be told about
 * (a ferret that stopped without saying done, and has no lead) does not raise an item of its own: it adds a {@link StuckRowSource}
 * here and the sweep lists its rows beside the tasks and agenda items, in the same words-and-time form, quietly.
 *
 * A source answers the rows that are stuck NOW: a row leaves the item the moment the source stops answering it. The key is the
 * row's identity (`idle:<ferret>`): the same key again is the same row, so a row is announced once, when it joins.
 *
 * The registry belongs to a kernel (one per running daemon), so a watcher reaches it with {@link stuckRowSourcesOf}, in `register`
 * or `arm`, without a shared hot file or a global.
 */
import type { StuckRow } from './stuck-work.ts';

export interface StuckRowSource {
  /** The rows stuck now. Throws when they cannot be read: the look is then skipped whole, so nothing is forgotten on a guess. */
  readonly rows: () => Promise<readonly StuckRow[]>;
}

export class StuckRowSources {
  private readonly sources = new Set<StuckRowSource>();

  /** Registers a source; the returned function takes it away again. */
  add(source: StuckRowSource): () => void {
    this.sources.add(source);
    return () => void this.sources.delete(source);
  }

  /** Every source's rows, one row per key (the first source to name a key wins), oldest first. */
  async rows(): Promise<readonly StuckRow[]> {
    const read = await Promise.all([...this.sources].map(async source => await source.rows()));
    const byKey = new Map<string, StuckRow>();
    for (const row of read.flat()) if (!byKey.has(row.key)) byKey.set(row.key, row);
    return [...byKey.values()].sort(
      (left, right) => left.since.localeCompare(right.since) || left.key.localeCompare(right.key),
    );
  }
}

const registries = new WeakMap<object, StuckRowSources>();

/** The registry of this daemon (its kernel): made on first use, the same one for every watcher. */
export function stuckRowSourcesOf(kernel: object): StuckRowSources {
  const held = registries.get(kernel);
  if (held !== undefined) return held;
  const made = new StuckRowSources();
  registries.set(kernel, made);
  return made;
}
