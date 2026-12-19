/**
 * What was spent today in some folders (or on the whole machine): the one typed question the Board's scheduler asks Usage,
 * so Board never writes a Usage query string and never learns how Usage matches a folder.
 *
 * A session counts for a folder when its working directory IS the folder or lies BELOW it, matched by whole path segments in
 * code (never a glob): `/work/p` holds `/work/p` and `/work/p/.worktrees/w1` and never `/work/project2`, and a folder or
 * session path may hold `*`, `?` or a newline, which are only characters. A session that matches several folders counts once.
 */
import { z } from 'zod';

/** The most folders one question names: a bound on the work one read does, past which the answer is `unknown`. */
export const SPENT_TODAY_MAX_FOLDERS = 64;

export interface SpentTodayRequest {
  /** The folders whose sessions count. Absent: every session on the machine. Present and empty: `unknown` (nothing was asked about). */
  readonly folders?: readonly string[];
  /** The IANA zone whose calendar day is "today". */
  readonly tz: string;
}

/**
 * The answer: whole USD micros, or WHY it cannot be said. `unknown` is never zero: a day nobody could price, a zone that is
 * no zone, a folder that is no absolute path or more folders than a read may take are all `unknown`, and a caller that
 * reads `unknown` must not treat the day as free.
 * `unpriced` counts the matched sessions with no cost: `micros` is then a lower bound.
 */
export const SpentTodaySchema = z.union([
  z.object({ micros: z.number().int().nonnegative(), unpriced: z.number().int().nonnegative() }).strict(),
  z.object({ unknown: z.string().min(1) }).strict(),
]);
export type SpentToday = z.infer<typeof SpentTodaySchema>;
