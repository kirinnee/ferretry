/**
 * A login's budget saved ONE LOGIN AT A TIME, through Usage's own route (`PATCH /v1/usage/budget`, docs/config-files.md rule 3):
 * the editor sends the login's whole entry made from the version IN EFFECT, or the time zone ALONE, never a text. A change that
 * waits in `usage.yaml` for another login is neither put into effect nor discarded by it, and one that waits for THIS login is
 * replaced by the person's newer word (the answer says so).
 */

import { type BudgetSaveAnswer, BudgetSaveAnswerSchema } from '../../contract/index.ts';
import type { UsageClient } from '../shell.ts';
import type { BudgetLimits } from './budget-model.ts';

const ROUTE = 'PATCH /v1/usage/budget' as const;

/**
 * Sets `login`'s budget to `budget` (`undefined` takes it away). The caller built `budget` from what is in effect and sends the etag
 * of the text those limits were read with: a file that moved since is a 409 and nothing is written.
 */
export async function saveLoginBudget(
  client: UsageClient,
  login: string,
  budget: BudgetLimits | undefined,
  etag: string,
): Promise<BudgetSaveAnswer> {
  return BudgetSaveAnswerSchema.parse(await client.call(ROUTE, { body: { login, budget: budget ?? null, etag } }));
}

/** Sets the zone budgets count their days in. ANY zone change loosens, so it is held: it is always its own call. */
export async function saveBudgetTimeZone(
  client: UsageClient,
  timeZone: string,
  etag: string,
): Promise<BudgetSaveAnswer> {
  return BudgetSaveAnswerSchema.parse(await client.call(ROUTE, { body: { timeZone, etag } }));
}
