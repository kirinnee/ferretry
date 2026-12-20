import type { FerretSummary, LinkChip } from '../../../contract/index.ts';

/**
 * THE LINK CHIP ON THE FLEET LIST (FT-24 part a): puts `link: { show: 'unreachable', since, held }` on the summary of a ferret
 * whose machine cannot be reached, and leaves every other summary as it is, the SAME object (a ferret on this machine, or on a
 * reachable one, is never touched, so the list route's unchanged-fleet check by identity still holds).
 *
 * It has the shape of the outdated mark (`list` and `one`) so the two chain over the same list and view reads without those
 * reads learning about a second kind of mark. Derived on every read: the chip is never stored, because the link is not the
 * ferret's fact but the daemon's.
 */
interface LinkMarkPorts {
  /** The chip for the machine this ferret's record names; `none` for a ferret on this machine. */
  readonly chip: (summary: FerretSummary) => LinkChip;
}

interface Marks {
  list(summaries: readonly FerretSummary[]): Promise<readonly FerretSummary[]>;
  one(summary: FerretSummary): Promise<FerretSummary>;
}

/** The link mark, with the same mark answered at once for a reader that is not a request (Device Sync's rows); identity is kept the same way. */
interface LinkMarks extends Marks {
  readonly mark: (summary: FerretSummary) => FerretSummary;
}

const sameChip = (a: LinkChip, b: LinkChip): boolean =>
  a.show === 'unreachable' && b.show === 'unreachable' && a.since === b.since && a.held === b.held;

export function linkMark(ports: LinkMarkPorts): LinkMarks {
  const made = new WeakMap<FerretSummary, { readonly chip: LinkChip; readonly summary: FerretSummary }>();
  const one = (summary: FerretSummary): FerretSummary => {
    if (summary.machine === undefined) return summary;
    const chip = ports.chip(summary);
    if (chip.show === 'none') return summary;
    const known = made.get(summary);
    if (known !== undefined && sameChip(known.chip, chip)) return known.summary;
    const marked: FerretSummary = { ...summary, link: chip };
    made.set(summary, { chip, summary: marked });
    return marked;
  };
  return {
    list: async summaries => summaries.map(one),
    one: async summary => one(summary),
    mark: one,
  };
}

/** Two marks over one read: the second (asked for when it is read, so a feature may bind it late) sees what the first made. */
export function chainMarks(first: Marks, second: () => Marks | undefined): Marks {
  return {
    list: async summaries => {
      const marked = await first.list(summaries);
      return (await second()?.list(marked)) ?? marked;
    },
    one: async summary => {
      const marked = await first.one(summary);
      return (await second()?.one(marked)) ?? marked;
    },
  };
}
