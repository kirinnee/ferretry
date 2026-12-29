import { type BurnLogin, weightedRises } from '../../../contract/quota-burn.ts';
import type { BurnRow } from '../../../contract/quota-together.ts';
import type { LoginBurn, QuotaHistoryState } from '../../../contract/wire.ts';

/** Readings are kept this long: the bars need 15 days (14 and a day for the viewer's zone), one more is margin. */
const KEEP_MS = 16 * 24 * 60 * 60 * 1000;
/**
 * At most this many readings of one login (the schema's own bound), and no two closer than `MIN_GAP_MS`: at that spacing 16 days
 * is 1536 readings, so the count never cuts the days. A reading is about 75 bytes as the file is written, so twenty logins at their
 * most are about 2.3 MB, under a state document's 4 MB.
 */
const KEEP_COUNT = 2000;
const MIN_GAP_MS = 15 * 60 * 1000;
/** Sources round a reset time differently (host sign-in says the same: `SAME_HOST_WINDOW_MS`): within a minute is the same reset. */
const SAME_RESET_MS = 60_000;
/** An Ultra week is 10 times a Pro week: what `size` is measured against (`quota-burn.ts`). */
const ULTRA_SIZE = 10;

/** One login's week as the list shows it. */
export interface WeekRow {
  readonly id: string;
  readonly usedPercent?: number;
  readonly resetsAt?: string;
  /** When the reading was taken (the usage's own `at`). */
  readonly at?: string;
}

const instant = (value: string | undefined): number | undefined => {
  if (value === undefined) return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};

const sameReset = (before: number, after: number): boolean =>
  before === after || (before !== 0 && after !== 0 && Math.abs(before - after) < SAME_RESET_MS);

/** The history after these readings, or nothing when no login's week changed (so nothing is written). */
export function recordWeeks(
  history: QuotaHistoryState,
  rows: readonly WeekRow[],
  now: number,
): QuotaHistoryState | undefined {
  const logins: Record<string, QuotaHistoryState['logins'][string]> = {};
  let changed = false;
  for (const row of rows) {
    const kept = history.logins[row.id] ?? [];
    const last = kept.at(-1);
    const resetsAt = instant(row.resetsAt) ?? 0;
    const at = Math.max(instant(row.at) ?? now, last?.[0] ?? 0);
    let next = kept;
    if (
      row.usedPercent !== undefined &&
      (last === undefined ||
        (at - last[0] >= MIN_GAP_MS && (last[1] !== row.usedPercent || !sameReset(last[2], resetsAt))))
    ) {
      next = [...kept, [at, row.usedPercent, resetsAt]];
      changed = true;
    }
    // A reading is kept only when it CHANGES, so the last one of a quiet login may be old and still true: the newest row older than
    // the window stays too (one per login), or a login that stood still for 16 days would start again from today.
    const recent = next.filter(sample => sample[0] >= now - KEEP_MS);
    const older = next.findLast(sample => sample[0] < now - KEEP_MS);
    const pruned = (older === undefined ? recent : [older, ...recent]).slice(-KEEP_COUNT);
    if (pruned.length !== next.length) changed = true;
    if (pruned.length > 0) logins[row.id] = pruned;
  }
  // A login that is gone leaves with its history: the file holds only the logins that are here.
  if (Object.keys(history.logins).some(id => !(id in logins) && history.logins[id]?.length)) changed = true;
  return changed ? { format: 1, logins } : undefined;
}

/** What the Status page draws its bars from: the climbs of each block's counted logins, weighed, and those whose size is not known. */
export function burnOf(history: QuotaHistoryState, rows: readonly BurnRow[], now: number): LoginBurn {
  const makers: LoginBurn['makers'][number][] = [];
  for (const kind of [...new Set(rows.map(row => row.kindId))].sort()) {
    const mine = rows.filter(row => row.kindId === kind);
    const logins: BurnLogin[] = mine.map(row => ({
      id: row.name,
      ...(row.size === undefined ? {} : { size: row.size }),
      samples: (history.logins[row.id] ?? []).map(([at, used, resetsAt]) => ({
        at,
        used,
        ...(resetsAt === 0 ? {} : { resetsAt }),
      })),
    }));
    const { rises, apart, sized, unknownSize } = weightedRises(logins, now);
    const held = mine.reduce((sum, row) => sum + (row.size === undefined ? 0 : row.size / ULTRA_SIZE), 0);
    // The bars are read from the first reading this computer saw of any counted login: one added later counts from its own first one.
    const firsts = mine.flatMap(row => history.logins[row.id]?.[0]?.[0] ?? []);
    makers.push({
      kind,
      rises: rises.map(rise => ({ at: rise.at, points: rise.points })),
      apart: apart.map(rise => ({ at: rise.at, points: rise.points })),
      sized,
      unknownSize,
      held,
      ...(firsts.length === 0 ? {} : { since: Math.min(...firsts) }),
    });
  }
  return { format: 1, makers };
}
