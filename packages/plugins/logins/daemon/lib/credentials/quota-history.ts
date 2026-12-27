import { type BurnLogin, weightedRises } from '../../../contract/quota-burn.ts';
import { byHarness, type HarnessKind, supportedKindOfKey } from '../shared/harness.ts';
import { CLAUDE_PLAN_SIZES } from '../../../contract/quota-together.ts';
import type { LoginBurn, QuotaHistoryState } from '../../../contract/wire.ts';

/** Readings of one login are kept this long, and at most this many (the schema's own bound). */
const KEEP_MS = 60 * 24 * 60 * 60 * 1000;
const KEEP_COUNT = 6000;
/** A maker with no size table: each login's week counts as one week of its own (an Ultra week is the unit, so 10). */
const OWN_WEEK_SIZE = 10;
/** An Ultra week is 10 times a Pro week: what `size` is measured against (`quota-burn.ts`). */
const ULTRA_SIZE = 10;

/** One login's week as the list shows it, and its maker. */
export interface WeekRow {
  readonly id: string;
  readonly harness: string;
  /** Claude's plan in our word (`pro`, `max`, `ultra`); absent where not known. */
  readonly planType?: string;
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
    let next = kept;
    if (row.usedPercent !== undefined && (last === undefined || last[1] !== row.usedPercent || last[2] !== resetsAt)) {
      const at = Math.max(instant(row.at) ?? now, last?.[0] ?? 0);
      next = [...kept, [at, row.usedPercent, resetsAt]];
      changed = true;
    }
    const pruned = next.filter(sample => sample[0] >= now - KEEP_MS).slice(-KEEP_COUNT);
    if (pruned.length !== next.length) changed = true;
    if (pruned.length > 0) logins[row.id] = pruned;
  }
  // A login that is gone leaves with its history: the file holds only the logins that are here.
  if (Object.keys(history.logins).some(id => !(id in logins) && history.logins[id]?.length)) changed = true;
  return changed ? { format: 1, logins } : undefined;
}

/** What the Status page draws its bars from: the climbs of each maker's logins, weighed, and the logins whose size is not known. */
export function burnOf(history: QuotaHistoryState, rows: readonly WeekRow[], now: number): LoginBurn {
  const makers: LoginBurn['makers'][number][] = [];
  const kinds = [...new Set(rows.flatMap(row => supportedKindOfKey(row.harness) ?? []))].sort();
  for (const kind of kinds) {
    const mine = rows.filter(row => supportedKindOfKey(row.harness) === kind);
    const logins: BurnLogin[] = mine.map(row => ({
      id: row.id,
      ...sizeOf(kind, row),
      samples: (history.logins[row.id] ?? []).map(([at, used, resetsAt]) => ({
        at,
        used,
        ...(resetsAt === 0 ? {} : { resetsAt }),
      })),
    }));
    const { rises, unknownSize } = weightedRises(logins, now);
    const held = logins.reduce((sum, login) => sum + (login.size === undefined ? 0 : login.size / ULTRA_SIZE), 0);
    makers.push({ kind, rises: rises.map(rise => ({ at: rise.at, points: rise.points })), unknownSize, held });
  }
  return { format: 1, makers };
}

/** Claude's size is its plan's (unknown where the plan is not); a maker with no plan table counts each login's week as one week of its own. */
const sizeOf = (kind: HarnessKind, row: WeekRow): { readonly size?: number } =>
  byHarness(kind, {
    claude: () => {
      const size =
        row.planType !== undefined && Object.hasOwn(CLAUDE_PLAN_SIZES, row.planType)
          ? CLAUDE_PLAN_SIZES[row.planType]
          : undefined;
      return size === undefined ? {} : { size };
    },
    codex: () => ({ size: OWN_WEEK_SIZE }),
  });
