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

/** The most sessions without a price one answer names (`unpriced` counts them all). */
export const SPENT_TODAY_MAX_NAMED = 10;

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
 * `micros` is what is KNOWN to be spent, so it is a lower bound while either of these stands:
 * - `unpriced` counts the matched sessions whose cost nobody can bound: a model of theirs has no price, or some of their use could not be read.
 *   `noPrice` names the first of them. One that seems never to have been asked anything is counted too: nothing tells it from one that could not be read.
 *   `onlyPricesMissing` stands when a price for its model is all that EVERY one of them lacks, so prices typed in by the owner end it.
 * - `uncertain` counts the ones known only as "at least" whose HIGHEST possible cost can be stated; `highestMicros` is the day with each
 *   of them at that highest cost. Both are absent when every known cost is exact (`micros` is then the whole of it).
 */
export const SpentTodaySchema = z.union([
  z
    .object({
      micros: z.number().int().nonnegative(),
      unpriced: z.number().int().nonnegative(),
      noPrice: z
        .array(z.object({ session: z.string().min(1), model: z.string().min(1).optional() }).strict())
        .max(SPENT_TODAY_MAX_NAMED)
        .optional(),
      onlyPricesMissing: z.literal(true).optional(),
      highestMicros: z.number().int().nonnegative().optional(),
      uncertain: z.number().int().positive().optional(),
    })
    .strict(),
  z.object({ unknown: z.string().min(1) }).strict(),
]);
export type SpentToday = z.infer<typeof SpentTodaySchema>;
