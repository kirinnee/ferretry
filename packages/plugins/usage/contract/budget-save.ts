import { z } from 'zod';
import { BudgetSchema, TimeZoneSchema } from './budget.ts';

/** A login id as `usage.yaml` spells it (the key of its `budgets` map). */
const LoginKeySchema = z.string().regex(/^[a-z0-9][a-z0-9-]*$/u, 'a login id is lowercase letters, digits and dashes');

/** The etag of `usage.yaml` on disk the edit was read with (`GET /v1/usage/budgets`): REQUIRED, a file that moved since is a `409`. */
const EtagSchema = z.string().min(1).max(200);

/**
 * WHAT THE EDIT STARTED FROM: the login's entry (`null`: it had none) or the zone (`null`: none named) that was in effect when the
 * person began, which `fy` and the form always send. The route compares it with what is in effect at the moment of the save and
 * answers `409` when it is not the same, writing nothing: that closes what the etag cannot (a text that is no YAML keeps its etag
 * while a lowering changes what is in effect). A caller that leaves it out is judged by the etag alone.
 */
const FromEntrySchema = BudgetSchema.nullable().optional();
const FromZoneSchema = TimeZoneSchema.nullable().optional();

/**
 * `PATCH /v1/usage/budget` (docs/config-files.md, rule 3): the person's own save of ONE LOGIN's budget, or of the time
 * zone, never of a text. The route names the login (or the zone) it was given and nothing else: it never takes a text, a
 * file name or any other key of `usage.yaml`, so a change that waits in the same file (a ferret's raise for another login,
 * say) is neither put into effect nor discarded by it unless it is the SAME login.
 *
 * `budget` is the login's WHOLE entry (`daily` and/or `weekly`, each with `trigger` and/or `hard`), made by the form from
 * the version IN EFFECT; `null` takes the login's budget away. The zone is its OWN second call: any change of it loosens, so
 * riding with a lowered budget it would hold that budget too.
 */
export const BudgetSaveSchema = z.union([
  z.strictObject({ login: LoginKeySchema, budget: BudgetSchema.nullable(), etag: EtagSchema, from: FromEntrySchema }),
  z.strictObject({ timeZone: TimeZoneSchema, etag: EtagSchema, from: FromZoneSchema }),
]);
export type BudgetSave = z.infer<typeof BudgetSaveSchema>;

/**
 * What the save came to. `budgets` and `timeZone` are the version IN EFFECT afterwards (never the text on disk; `timeZone` is
 * absent when the file names none), so a held save shows what is really in force. `waiting` is what still waits in `usage.yaml`
 * for the owner (sentences, no values beyond what the sentence says: this save's own change when it loosened and was held, or
 * somebody else's that it left alone); `replaced` is what this save took out of the waiting change because it named the same
 * login (the person's newer word wins). `problem`: `usage.yaml` does not check after this save, so its last good version is in
 * effect and nothing newer is.
 */
export const BudgetSaveAnswerSchema = z.strictObject({
  outcome: z.enum(['applied', 'pending']),
  etag: z.string(),
  budgets: z.record(LoginKeySchema, BudgetSchema),
  timeZone: TimeZoneSchema.optional(),
  waiting: z.array(z.string()),
  replaced: z.array(z.string()),
  problem: z.boolean(),
});
export type BudgetSaveAnswer = z.infer<typeof BudgetSaveAnswerSchema>;
