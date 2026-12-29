/**
 * What was spent today in some folders, from the analytics rows (see `contract/spend.ts`). Pure: rows and the instant are
 * handed in, so the day is the caller's clock and nothing here reads one.
 *
 * Matching is by PATH SEGMENT in code: a session is in a folder when its working directory's segments start with the folder's
 * segments. A glob would match `/work/q*` against `/work/qa/...` and cannot say a name that holds `*` or `?`; a segment
 * comparison treats every character of a name as itself, so a sibling that merely shares a prefix (`/work/project2` beside
 * `/work/p`), a name holding `*`, `?` or a line break, and a hundred worktrees below the folder all land where they belong.
 * No grouped query is made, so there is no group cap to hit.
 */
import {
  type AnalyticsRawSession,
  costFloorReason,
  isPriceAllThatIsMissing,
  SPENT_TODAY_MAX_FOLDERS,
  SPENT_TODAY_MAX_NAMED,
  type SpentToday,
  type SpentTodayRequest,
} from '../../../contract/index.ts';
import { isTimeZone, zonedDay } from './time-zone.ts';

/** The segments of an ABSOLUTE path (`/a/b/` is `['a','b']`, `/` is `[]`), or `null` for one that is not absolute. */
export const segmentsOf = (path: string): readonly string[] | null =>
  path.startsWith('/') ? path.split('/').filter(segment => segment !== '') : null;

const startsWith = (path: readonly string[], root: readonly string[]): boolean =>
  root.every((segment, at) => path[at] === segment);

/** Whether `cwd` is `folder` or lies below it, by whole segments. A path that is not absolute is in no folder. */
export const isUnderFolder = (cwd: string, folder: string): boolean => {
  const below = segmentsOf(cwd);
  const root = segmentsOf(folder);
  return below !== null && root !== null && startsWith(below, root);
};

const unknown = (why: string): SpentToday => ({ unknown: why });

/** What one session adds to the day: its known cost and the most it can be. `highest: null`: nobody can say. */
interface Cost {
  readonly known: number;
  readonly highest: number | null;
}

/**
 * NOTHING IS FREE HERE, also not a ferret that seems never to have been asked anything: its missing conversation cannot be told from one that
 * could not be read, and the count of prompts sees none that was typed straight into its terminal.
 *
 * No bound stands for a row that may LACK TOKENS (`lacksTokens`; one counted by the old rules, whose reader stopped at a size), nor for one
 * that ran on a model with no price beside others: what is not there cannot be priced at its dearest.
 */
const costOf = (row: AnalyticsRawSession, highestOf: (row: AnalyticsRawSession) => number | null): Cost => {
  const cost = row.equivalentApiCostUsdMicros;
  const known = Math.round(cost ?? 0);
  if (cost !== null && costFloorReason(row) === undefined && row.countedOldWay !== true)
    return { known, highest: known };
  if (row.lacksTokens === true || row.countedOldWay === true) return { known, highest: null };
  if (row.atLeast === true && row.unpricedModel !== undefined) return { known, highest: null };
  const highest = highestOf(row);
  return { known, highest: highest === null ? null : Math.max(known, highest) };
};

/**
 * Whether a price for its model is all that keeps nobody from saying what this session cost: every token is there and counted the new way, or
 * an older count stands ONLY because that price is missing (`keptForPrice`), so a price has it counted again.
 */
const lacksOnlyAPrice = (row: AnalyticsRawSession): boolean => {
  if (row.lacksTokens === true) return false;
  if (row.countedOldWay === true) return row.keptForPrice !== undefined;
  return row.equivalentApiCostUsdMicros === null
    ? isPriceAllThatIsMissing(row.costGap)
    : row.unpricedModel !== undefined;
};

/**
 * The day's cost of the sessions in `request.folders` (every session when it is absent). `now` is the instant the day is
 * read at; a session's day is the zone's calendar day of its creation (the day it was stored with when it has none).
 * `highestOf` is the most a session can have cost (`highest-cost.ts`), `null` when nobody can say.
 */
export const spentToday = (
  rows: readonly AnalyticsRawSession[],
  request: SpentTodayRequest,
  now: string,
  highestOf: (row: AnalyticsRawSession) => number | null = () => null,
): SpentToday => {
  if (!isTimeZone(request.tz)) return unknown(`${JSON.stringify(request.tz)} is not an IANA time zone`);
  const today = zonedDay(now, request.tz);
  if (today === null) return unknown('the clock gave no instant to read today at');
  const named = request.folders;
  if (named !== undefined && named.length === 0) return unknown('no folder was named');
  if (named !== undefined && named.length > SPENT_TODAY_MAX_FOLDERS)
    return unknown(`more than ${SPENT_TODAY_MAX_FOLDERS} folders were named`);
  const roots = named?.map(folder => ({ folder, segments: segmentsOf(folder) }));
  const relative = roots?.find(root => root.segments === null);
  if (relative !== undefined) return unknown(`${JSON.stringify(relative.folder)} is not an absolute folder`);
  let micros = 0;
  let highestMicros = 0;
  let uncertain = 0;
  let onlyPrices = true;
  const noPrice: { session: string; model?: string }[] = [];
  for (const row of rows) {
    if ((row.createdAt === null ? row.day : zonedDay(row.createdAt, request.tz)) !== today) continue;
    if (roots !== undefined) {
      const below = row.cwd === null ? null : segmentsOf(row.cwd);
      if (below === null || !roots.some(root => startsWith(below, root.segments ?? []))) continue;
    }
    const { known, highest } = costOf(row, highestOf);
    micros += known;
    highestMicros += highest ?? known;
    const model = row.keptForPrice ?? row.unpricedModel ?? row.pricingModel ?? row.model;
    if (highest === null) {
      noPrice.push({ session: row.id, ...(model === null ? {} : { model }) });
      onlyPrices &&= lacksOnlyAPrice(row);
    } else if (highest > known) uncertain += 1;
  }
  return {
    micros,
    unpriced: noPrice.length,
    ...(noPrice.length === 0
      ? {}
      : {
          noPrice: noPrice.slice(0, SPENT_TODAY_MAX_NAMED),
          ...(onlyPrices ? { onlyPricesMissing: true as const } : {}),
        }),
    ...(uncertain === 0 ? {} : { highestMicros, uncertain }),
  };
};
