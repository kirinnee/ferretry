import { COMPARE_METRICS, type ContextCompare, MEDIAN_PACKS, MEDIAN_PACKS_NEEDED } from '../../../contract/index.ts';

/** What one ended pack spent per turn: the three figures the comparison sets a scope against. `null` is not stated. */
export interface PackFigures {
  readonly inPerTurn: number | null;
  readonly cacheHitPercent: number | null;
  readonly costPerTurnUsdMicros: number | null;
}

/** The fields of an analytics index row the comparison reads. */
export interface IndexedSession {
  readonly id: string;
  readonly parent: string | null;
  readonly finishedAt: string;
  readonly inputTokens: number | null;
  readonly cachedInputTokens: number | null;
  readonly cacheWriteInputTokens: number | null;
  readonly turns: number | null;
  readonly costUsdMicros: number | null;
}

const sum = (values: readonly (number | null)[]): number | null =>
  values.some(value => value === null) ? null : values.reduce<number>((total, value) => total + (value ?? 0), 0);

/**
 * The machine's last ended packs, newest first, as per-turn figures. A pack is the tree under a ferret that started none; it
 * has ended when every ferret the index holds under it has and its root is one of them (a pack whose root still runs has no row
 * for it). A figure any member could not state is not stated for the pack, never counted as zero. The pack holding
 * `exclude` is left out, so a finished pack is never set against itself.
 */
export function endedPacks(rows: readonly IndexedSession[], exclude: string | undefined): readonly PackFigures[] {
  const byId = new Map(rows.map(row => [row.id, row]));
  const rootOf = (row: IndexedSession): IndexedSession | undefined => {
    let at = row;
    for (let hops = 0; hops < 10_000; hops += 1) {
      if (at.parent === null) return at;
      const next = byId.get(at.parent);
      if (next === undefined) return undefined;
      at = next;
    }
    return undefined;
  };
  const packs = new Map<string, IndexedSession[]>();
  for (const row of rows) {
    const root = rootOf(row);
    if (root !== undefined) packs.set(root.id, [...(packs.get(root.id) ?? []), row]);
  }
  const excluded = exclude === undefined ? undefined : byId.get(exclude);
  const excludedRoot = excluded === undefined ? undefined : rootOf(excluded)?.id;
  return [...packs.entries()]
    .filter(([root]) => root !== excludedRoot)
    .map(([, members]) => ({
      members,
      ended:
        members
          .map(m => m.finishedAt)
          .sort()
          .at(-1) ?? '',
    }))
    .sort((a, b) => b.ended.localeCompare(a.ended))
    .slice(0, MEDIAN_PACKS)
    .map(({ members }): PackFigures => {
      const turns = sum(members.map(member => member.turns));
      const input = sum(members.map(member => member.inputTokens));
      const cached = sum(members.map(member => member.cachedInputTokens));
      const written = sum(members.map(member => member.cacheWriteInputTokens));
      const cost = sum(members.map(member => member.costUsdMicros));
      const billed = input === null || cached === null || written === null ? null : input + cached + written;
      return {
        inPerTurn: billed === null || turns === null || turns === 0 ? null : Math.round(billed / turns),
        cacheHitPercent:
          billed === null || cached === null || billed === 0 ? null : Math.round((cached / billed) * 1000) / 10,
        costPerTurnUsdMicros: cost === null || turns === null || turns === 0 ? null : Math.round(cost / turns),
      };
    });
}

/** The value at fraction `q` of the sorted values, by linear interpolation. */
const quantile = (sorted: readonly number[], q: number): number => {
  const at = (sorted.length - 1) * q;
  const low = Math.floor(at);
  const high = Math.ceil(at);
  return (sorted[low] as number) + ((sorted[high] as number) - (sorted[low] as number)) * (at - low);
};

/**
 * This scope against the middle of the last ended packs. Under {@link MEDIAN_PACKS_NEEDED} packs there is no middle to
 * speak of, so it says "not enough packs yet" instead of a range; a figure fewer packs than that could state is left out.
 */
export function compareOf(packs: readonly PackFigures[], thisPack: PackFigures): ContextCompare {
  if (packs.length < MEDIAN_PACKS_NEEDED)
    return { status: 'not-enough', packs: packs.length, needed: MEDIAN_PACKS_NEEDED };
  const metrics = COMPARE_METRICS.flatMap(key => {
    const values = packs.flatMap(pack => (pack[key] === null ? [] : [pack[key]])).sort((a, b) => a - b);
    if (values.length < MEDIAN_PACKS_NEEDED) return [];
    return [
      {
        key,
        thisPack: thisPack[key],
        p25: quantile(values, 0.25),
        median: quantile(values, 0.5),
        p75: quantile(values, 0.75),
      },
    ];
  });
  return metrics.length === 0
    ? { status: 'not-enough', packs: packs.length, needed: MEDIAN_PACKS_NEEDED }
    : { status: 'ok', packs: packs.length, metrics };
}
