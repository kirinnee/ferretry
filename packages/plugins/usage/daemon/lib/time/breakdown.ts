import type { TimeBreakdownRow, TimeCommandSchema, TimeKind } from '../../../contract/index.ts';
import type { z } from 'zod';

/**
 * THE EXACT SUM A FOLDED SPAN CANNOT GIVE. The spans sent to the page are folded: a folded span lost its tool and command, so they
 * cannot be added up by what the ferret did. This is kept where a stretch is written down (`put` in fold.ts), BEFORE any folding:
 * the time and the number of stretches per (kind, waiting, command word, tool, masked target). Every written millisecond lands in
 * exactly one cell, so the cells add up to the fold's `totals` (and so to the wall).
 *
 * BOUNDED. At most {@link BREAKDOWN_LIMITS}.named cells name a tool or a target (a file NAME a ferret touched, never a path); the rest are poured into
 * ONE "other" cell per (kind, waiting) that says so (`other`), keeping the SUM, in time and count, exact. A named cell is therefore "at
 * least this much" once an `other` cell of its kind exists: what was poured never comes back, so a name poured early and used again
 * shows only its time since. Only the split between a name and `other` is approximate, never the sum. The cells with neither a tool nor a
 * target (a model request, a gap) are at most one per (kind, waiting) and are never poured. Between prunes the fold holds up to
 * {@link BREAKDOWN_LIMITS}.pruneAt named cells so that a name that is only beginning to grow is not lost the moment it appears.
 *
 * Pure; the map is changed in place. Plain data, so `structuredClone` copies it.
 */

type Command = z.infer<typeof TimeCommandSchema>;

export interface BreakdownCell {
  readonly kind: TimeKind;
  readonly waiting: boolean;
  readonly command?: Command;
  readonly tool?: string;
  readonly target?: string;
  readonly other?: true;
  ms: number;
  count: number;
}

export type Breakdown = Map<string, BreakdownCell>;

export const BREAKDOWN_LIMITS = { named: 200, pruneAt: 400 } as const;

/** What a cell is told apart by. A separator no name holds (a NUL), so two different cells never share a key. */
const SEP = '\u0000';
const keyOf = (cell: Pick<BreakdownCell, 'kind' | 'waiting' | 'command' | 'tool' | 'target' | 'other'>): string =>
  [
    cell.kind,
    cell.waiting ? 1 : 0,
    cell.command ?? '',
    cell.tool ?? '',
    cell.target ?? '',
    cell.other === true ? 'o' : '',
  ].join(SEP);

const isNamed = (cell: BreakdownCell): boolean =>
  cell.other !== true && (cell.tool !== undefined || cell.target !== undefined);

export interface Stretch {
  readonly kind: TimeKind;
  readonly waiting: boolean;
  readonly from: number;
  readonly to: number;
  readonly command?: Command;
  readonly tool?: string;
  readonly target?: string;
}

/** Adds one written stretch. `continued` is true when it extends the span before it (the same call going on): its time counts, it is no new stretch. */
export function addStretch(map: Breakdown, stretch: Stretch, continued: boolean): void {
  const ms = stretch.to - stretch.from;
  if (ms <= 0) return;
  const key = keyOf(stretch);
  const cell = map.get(key);
  if (cell !== undefined) {
    cell.ms += ms;
    if (!continued) cell.count += 1;
    return;
  }
  map.set(key, {
    kind: stretch.kind,
    waiting: stretch.waiting,
    ...(stretch.command === undefined ? {} : { command: stretch.command }),
    ...(stretch.tool === undefined ? {} : { tool: stretch.tool }),
    ...(stretch.target === undefined ? {} : { target: stretch.target }),
    ms,
    count: continued ? 0 : 1,
  });
  let named = 0;
  for (const other of map.values()) if (isNamed(other)) named += 1;
  // The cell just written is never poured: the next piece of the same call comes with `continued` and must land in it, not start a cell at count 0.
  if (named > BREAKDOWN_LIMITS.pruneAt) prune(map, BREAKDOWN_LIMITS.named, key);
}

/** Keeps the largest {@link BREAKDOWN_LIMITS}.named named cells; the rest go into one "other" cell per (kind, waiting). Exact in time and count. */
function prune(map: Breakdown, keep: number = BREAKDOWN_LIMITS.named, written?: string): void {
  const named = [...map.entries()]
    .filter(([key, cell]) => key !== written && isNamed(cell))
    .sort(([, a], [, b]) => b.ms - a.ms || b.count - a.count);
  for (const [key, cell] of named.slice(keep)) {
    map.delete(key);
    const home = { kind: cell.kind, waiting: cell.waiting, other: true as const };
    const homeKey = keyOf(home);
    const held = map.get(homeKey);
    if (held === undefined) map.set(homeKey, { ...home, ms: cell.ms, count: cell.count });
    else {
      held.ms += cell.ms;
      held.count += cell.count;
    }
  }
}

/** The cells as they leave the fold: pruned to `named` named cells (on a copy, the fold is not touched), largest first, in a fixed order on a tie. */
export function breakdownRows(map: Breakdown, named: number = BREAKDOWN_LIMITS.named): TimeBreakdownRow[] {
  const copy: Breakdown = new Map([...map.entries()].map(([key, cell]) => [key, { ...cell }]));
  prune(copy, named);
  return [...copy.values()]
    .map(cell => ({
      kind: cell.kind,
      waiting: cell.waiting,
      ...(cell.command === undefined ? {} : { command: cell.command }),
      ...(cell.tool === undefined ? {} : { tool: cell.tool }),
      ...(cell.target === undefined ? {} : { target: cell.target }),
      ...(cell.other === true ? { other: true as const } : {}),
      ms: cell.ms,
      count: cell.count,
    }))
    .sort(
      (a, b) =>
        b.ms - a.ms ||
        a.kind.localeCompare(b.kind) ||
        (a.tool ?? '').localeCompare(b.tool ?? '') ||
        (a.target ?? '').localeCompare(b.target ?? '') ||
        (a.command ?? '').localeCompare(b.command ?? ''),
    );
}
