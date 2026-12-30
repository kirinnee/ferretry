/**
 * JOINING AGENDA ITEMS (the owner, 2026-12-29: "allow them to ... merge"): `POST /v1/agendas/:id/merge` joins the items named in the body INTO
 * the item `:id`, and `POST /v1/agendas/:id/unmerge` takes a join of `:id` back. Strict, since it is written.
 * Who may: the owner, a lead for its own items and those of the ferrets below it, a helper for its own (the daemon decides; a ferret always says why).
 */
import { z } from 'zod';
import { AskIdSchema } from './ids.ts';

/** The most items one call joins. */
export const ITEM_JOIN_LIMIT = 20;
/** The longest reason a join carries (the same line a join of topics carries). */
export const ITEM_JOIN_WHY_LIMIT = 400;

export const ItemJoinSchema = z.strictObject({
  from: z.array(AskIdSchema).min(1).max(ITEM_JOIN_LIMIT),
  why: z.string().max(ITEM_JOIN_WHY_LIMIT).optional(),
  /** The items ask the owner the SAME thing: an open question of the ferret's own then closes as withdrawn (never as answered) and stands whole in the tab. */
  same: z.boolean().optional(),
});
export type ItemJoin = z.infer<typeof ItemJoinSchema>;

/** What a join answers: what closed, what stays open beside it, and where everything stands now. */
export const ItemJoinResultSchema = z.object({
  /** The item everything went to: the END of the chain when the one named was itself joined into another. */
  into: AskIdSchema,
  /** The items that closed into it. */
  joined: z.array(AskIdSchema),
  /** The items that still wait for the owner: they stay open, and each names the other. */
  open: z.array(AskIdSchema),
  /** The items of the call for which nothing was left to do. */
  already: z.array(AskIdSchema),
  /** How many tabs `into` gained. */
  tabs: z.number().int(),
  /** Sentences the caller should read: what stays open and why, what did not fit. */
  notes: z.array(z.string()),
  /** Undo is there until this instant; empty when nothing was done. */
  undoUntil: z.string(),
});
export type ItemJoinResult = z.infer<typeof ItemJoinResultSchema>;

/** What taking a join back answers. */
export const ItemUnjoinResultSchema = z.object({
  undone: z.boolean(),
  /** The item that stands on its own again. */
  item: AskIdSchema,
  /** The item it had been joined into, or stood beside. */
  from: AskIdSchema,
  notes: z.array(z.string()),
});
export type ItemUnjoinResult = z.infer<typeof ItemUnjoinResultSchema>;
