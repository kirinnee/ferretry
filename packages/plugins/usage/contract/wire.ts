import { LoginBudgetSchema } from '@ferretry/plugin-logins/contract';
import { z } from 'zod';
import { BudgetSchema, TimeZoneSchema } from './budget.ts';
import { LoginIdSchema } from './ids.ts';
import { LoginPauseSchema } from './pause.ts';

/** One login's standing against its budget, with the pause it is under (if any). */
export const BudgetStandingSchema = z.strictObject({
  login: LoginIdSchema,
  budget: LoginBudgetSchema,
  pause: LoginPauseSchema.optional(),
});
export type BudgetStanding = z.infer<typeof BudgetStandingSchema>;

/**
 * `GET /v1/usage/budgets`, two kinds of fact that must never be mixed:
 * - `limits`, `timeZone` and `etag` are what is IN EFFECT: the kernel's version of `usage.yaml` (its limits and zone), and the
 *   etag of the text on disk they were read with. A surface that EDITS a budget (fy, the form) starts from these and sends that etag.
 * - `budgets` is the METER: each budgeted login's spend and level, from the last measurement. Empty until the meter has read once
 *   (`measured: false` on each); it changes only when a tick has read every ferret's turns, so it is never a limit to edit from.
 */
export const BudgetsViewSchema = z.strictObject({
  budgets: z.array(BudgetStandingSchema).readonly(),
  limits: z.record(LoginIdSchema, BudgetSchema),
  timeZone: TimeZoneSchema.optional(),
  /** Whether `GET /usage` and `GET /metrics` answer without a credential, as IN EFFECT (the file may name another, waiting). */
  publicFeed: z.boolean().optional(),
  etag: z.string(),
});
export type BudgetsView = z.infer<typeof BudgetsViewSchema>;

/** The login's OWN entry of `limits`: a login called "constructor" has none, whatever the prototype holds. */
export const loginLimits = (limits: BudgetsView['limits'], login: string): z.infer<typeof BudgetSchema> | undefined =>
  Object.hasOwn(limits, login) ? (limits as Record<string, z.infer<typeof BudgetSchema>>)[login] : undefined;

/**
 * `GET /v1/usage/budgets` as a FERRET reads it: for each budgeted login its own lineage runs on, whether the login is
 * paused and nothing else. A spent amount, an unpriced count or a threshold level is a figure derived from every ferret on
 * the login, so a ferret never sees one; the owner and a person read `BudgetsView`.
 */
export const FerretBudgetsViewSchema = z.strictObject({
  budgets: z.array(z.strictObject({ login: LoginIdSchema, paused: z.boolean() })).readonly(),
});
export type FerretBudgetsView = z.infer<typeof FerretBudgetsViewSchema>;
