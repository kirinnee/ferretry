import { z } from 'zod';
import { FerretIdSchema } from './ids.ts';

/**
 * A ferret changing its OWN settings: the model, the reasoning effort and fast mode it runs on (`fy ferret model|effort|fast`
 * and the `ferret_settings` tool). One request names what to change and at least one thing; the daemon answers one receipt.
 *
 * "Thinking" is the effort: Claude calls the level it reasons at its effort, and Codex its reasoning effort, so there is one
 * word here and the harness's own catalog says which levels a model takes.
 */
const CHANGE_SHAPE = {
  /** A model id the harness's own catalog advertises (or any id, where the catalog says custom ids are allowed). */
  model: z.string().min(1).max(200).optional(),
  /** A reasoning level the chosen (or current) model takes. */
  effort: z.string().min(1).max(60).optional(),
  /** Fast mode on or off. */
  fast: z.boolean().optional(),
};

const hasAChange = (change: { readonly model?: string; readonly effort?: string; readonly fast?: boolean }): boolean =>
  change.model !== undefined || change.effort !== undefined || change.fast !== undefined;
const NOTHING = { message: 'name a model, an effort or fast mode to change', path: ['model'] };

/** What to change, for the route (the ferret is the path's). */
export const FerretSettingsChangeSchema = z.strictObject(CHANGE_SHAPE).refine(hasAChange, NOTHING);
export type FerretSettingsChange = z.infer<typeof FerretSettingsChangeSchema>;

/** What to change, for the tool: the ferret defaults to the one calling. */
export const FerretSettingsToolInputSchema = z
  .strictObject({ ...CHANGE_SHAPE, ferret: z.string().min(1).max(200).optional() })
  .refine(hasAChange, NOTHING);
export type FerretSettingsToolInput = z.infer<typeof FerretSettingsToolInputSchema>;

/**
 * What came of it: `applied` (the pane took it now), `queued` (the ferret was mid-turn, so it is applied the moment that
 * turn ends — never typed into a busy pane) or `held` (only the owner may do it: a ferret's ask to turn fast mode ON,
 * which spends more and is kept by the harness for every ferret on the login). `change` is what was applied or queued;
 * `held` is the part that waits for the owner. Names and ids only; `summary` is the sentence the caller reads.
 */
export const FerretSettingsReceiptSchema = z.strictObject({
  ferret: FerretIdSchema,
  outcome: z.enum(['applied', 'queued', 'held']),
  change: z.strictObject(CHANGE_SHAPE),
  held: z.strictObject({ fast: z.literal(true) }).optional(),
  summary: z.string().min(1),
});
export type FerretSettingsReceipt = z.infer<typeof FerretSettingsReceiptSchema>;

/** The header that names a request (the route generates none). An id is single-use per ferret: one still queued or in flight is refused ("still in progress; use a new id"), and so is one the runtime ledger already holds ("already used; use a new id"). */
export const FERRET_SETTINGS_REQUEST_ID_HEADER = 'x-fy-request-id';
