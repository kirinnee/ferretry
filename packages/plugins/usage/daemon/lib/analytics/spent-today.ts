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
  SPENT_TODAY_MAX_FOLDERS,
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

/**
 * The day's cost of the sessions in `request.folders` (every session when it is absent). `now` is the instant the day is
 * read at; a session's day is the zone's calendar day of its creation (the day it was stored with when it has none).
 */
export const spentToday = (
  rows: readonly AnalyticsRawSession[],
  request: SpentTodayRequest,
  now: string,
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
  let unpriced = 0;
  for (const row of rows) {
    if ((row.createdAt === null ? row.day : zonedDay(row.createdAt, request.tz)) !== today) continue;
    if (roots !== undefined) {
      const below = row.cwd === null ? null : segmentsOf(row.cwd);
      if (below === null || !roots.some(root => startsWith(below, root.segments ?? []))) continue;
    }
    if (row.equivalentApiCostUsdMicros === null) unpriced += 1;
    else micros += Math.round(row.equivalentApiCostUsdMicros);
  }
  return { micros, unpriced };
};
