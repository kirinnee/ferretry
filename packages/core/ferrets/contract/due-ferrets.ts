import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { FerretIdSchema } from './ids.ts';

/** The raise key of the notice that says which ferrets are due to be deleted by age; its page draws them with a Keep press each. */
export const DELETE_WARNING_KEY = 'ferrets.delete-warning';
/** The most ferrets one answer lists and one press names. */
export const DUE_FERRETS_MAX = 1_000;

/** One archived ferret, as its own documents say it: a name alone says nothing after a month. */
export const DueFerretSchema = z.strictObject({
  id: FerretIdSchema,
  name: z.string().min(1).optional(),
  title: z.string().min(1).optional(),
  /** The last two names of its folder (`work/garden`). */
  folder: z.string().min(1).optional(),
  endedAt: InstantSchema,
  /** The owner pressed Keep: nothing deletes it. */
  kept: z.boolean(),
  /** The owner let go of it less than a day ago: nothing deletes it before this. */
  staysUntil: InstantSchema.optional(),
});
export type DueFerret = z.infer<typeof DueFerretSchema>;

/** Which archived ferrets a list or a press is about: those whose time is up now (the notice), or every one, the next to go first (Settings). */
export const DueScopeSchema = z.enum(['due', 'archived']);
export type DueScope = z.infer<typeof DueScopeSchema>;

/** `GET /v1/archived-ferrets?scope=`, and what both presses answer: the one that ended first on top. */
export const DueFerretsViewSchema = z.strictObject({
  ferrets: z.array(DueFerretSchema),
  /** How many there are, also past what one answer lists. */
  total: z.number().int().nonnegative(),
  /** How long after it stopped a ferret is deleted; `null`: the setting is off; absent: not known yet, for the first minute after a start. */
  deleteAfterMs: z.number().int().positive().nullable().optional(),
  /** Absent once it runs: `asks` before the owner said yes on the item, then the moment the first one goes. */
  begins: z.union([z.literal('asks'), InstantSchema]).optional(),
  /** The open item that asks: only there, and only on this one, the two buttons stand. */
  ask: z.string().min(1).optional(),
  /** How many of all of them the owner keeps. */
  kept: z.number().int().nonnegative(),
});
export type DueFerretsView = z.infer<typeof DueFerretsViewSchema>;

/** `POST /v1/archived-ferrets/deleting`: the two buttons of the item. `begin` names the item that was read, so a yes to an old one starts nothing. */
export const DeletingChoiceSchema = z.discriminatedUnion('choice', [
  z.strictObject({ choice: z.literal('begin'), ask: z.string().min(1).max(64) }),
  z.strictObject({ choice: z.literal('never') }),
]);
export type DeletingChoice = z.infer<typeof DeletingChoiceSchema>;

/**
 * `POST /v1/archived-ferrets/keep` and `…/let-go`: these, or `all` of the scope as it is in the moment of the press (one that comes later is
 * not among them). Two doors, because letting go lets something be deleted: it asks for the right that deleting itself asks for.
 */
export const KeepFerretsSchema = z.strictObject({
  ferrets: z.union([z.literal('all'), z.array(FerretIdSchema).min(1).max(DUE_FERRETS_MAX)]),
  scope: DueScopeSchema,
});
export type KeepFerrets = z.infer<typeof KeepFerretsSchema>;
