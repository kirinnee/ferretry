import { z } from 'zod';
import { FerretIdSchema } from './ids.ts';

/**
 * A ferret changing its OWN settings: the model and the reasoning effort it runs on (`fy ferret model|effort` and the
 * `ferret_settings` tool). One request names what to change and at least one thing; the daemon answers one receipt.
 *
 * "Thinking" is the effort: Claude calls the level it reasons at its effort, and Codex its reasoning effort, so there is one
 * word here and the harness's own catalog says which levels a model takes. Fast mode is not here: it costs more, so it stays
 * the owner's (`fy ferret fast` does not exist).
 */
const CHANGE_SHAPE = {
  /** A model id the harness's own catalog advertises (or any id, where the catalog says custom ids are allowed). */
  model: z.string().min(1).max(200).optional(),
  /** A reasoning level the chosen (or current) model takes. */
  effort: z.string().min(1).max(60).optional(),
};

const hasAChange = (change: { readonly model?: string; readonly effort?: string }): boolean =>
  change.model !== undefined || change.effort !== undefined;
const NOTHING = { message: 'name a model or an effort to change', path: ['model'] };

/** What to change, for the route (the ferret is the path's). */
export const FerretSettingsChangeSchema = z.strictObject(CHANGE_SHAPE).refine(hasAChange, NOTHING);
export type FerretSettingsChange = z.infer<typeof FerretSettingsChangeSchema>;

/** What to change, for the tool: the ferret defaults to the one calling. */
export const FerretSettingsToolInputSchema = z
  .strictObject({ ...CHANGE_SHAPE, ferret: z.string().min(1).max(200).optional() })
  .refine(hasAChange, NOTHING);
export type FerretSettingsToolInput = z.infer<typeof FerretSettingsToolInputSchema>;

/**
 * What came of it: `applied` (the pane took it now) or `queued` (the ferret was mid-turn, so it is applied the moment it is
 * back at its prompt — never typed into a busy pane). `change` is what was applied or queued. Names and ids only; `summary`
 * is the sentence the caller reads.
 */
export const FerretSettingsReceiptSchema = z.strictObject({
  ferret: FerretIdSchema,
  outcome: z.enum(['applied', 'queued']),
  change: z.strictObject(CHANGE_SHAPE),
  summary: z.string().min(1),
});
export type FerretSettingsReceipt = z.infer<typeof FerretSettingsReceiptSchema>;

/** The header that names a request (the route generates none). An id is single-use per ferret: one the runtime ledger already holds is refused ("already used; use a new id"), whatever the request asks for. */
export const FERRET_SETTINGS_REQUEST_ID_HEADER = 'x-fy-request-id';
