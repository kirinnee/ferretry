/**
 * The answer of `GET /v1/search` as the code BEFORE the paging metadata parses it: the base commit's
 * `WorkSearchResponseSchema` (4d0eb1ec0c, `contract/wire-search.ts`), frozen here. It is strict: a key it does not know refuses the
 * whole answer, which is why a daemon that adds a key must send it only to a caller that asked (`v=2`). Its hit is unchanged.
 */
import { z } from 'zod';
import { MAX_WORK_SEARCH_LIMIT, WorkHitSchema } from '../../contract/index.ts';

export const BaseWorkSearchResponseSchema = z.strictObject({
  hits: z.array(WorkHitSchema).max(MAX_WORK_SEARCH_LIMIT),
  total: z.number().int().nonnegative(),
  indexed: z.strictObject({ cards: z.number().int().nonnegative(), asks: z.number().int().nonnegative() }),
  olderHidden: z.number().int().nonnegative().optional(),
});
