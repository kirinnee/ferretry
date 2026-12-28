import { z } from 'zod';

/**
 * THE TALK OF ONE ITEM ("History" under an item): what its ferret wrote and what the owner replied, in order of time (the owner, 2026-12-28: "it
 * should also show what the agent reply to it, so we can see a full convo for. this specific agenda"). `GET /v1/agendas/:id/talk`, read when History is opened.
 */

/** How many writes of one item keep their words. Past it the oldest go, and the talk says so (`older`). */
export const MAX_KEPT_ANSWERS = 200;
/** The most characters of ferrets' words in one answer of the route: the newest go first. */
export const MAX_TALK_CHARS = 200_000;

const AnswerEntrySchema = z.object({
  kind: z.literal('answer'),
  /** Written after the owner's reply to this round (1 is the first); 0: before any reply. */
  round: z.number().int().min(0),
  at: z.string(),
  /** Who wrote it: a ferret's id, or the part of the program that raised the item. */
  by: z.string(),
  words: z.string(),
});
/** The owner's reply to a round: its words stand on the item's own read (`agenda.rounds[round - 1]`), which every reader has. */
const ReplyEntrySchema = z.object({
  kind: z.literal('reply'),
  round: z.number().int().min(1),
  /** It answered a Request for a code: a reader says "You answered" and never draws what was typed. */
  held: z.literal(true).optional(),
});
/** Something was written after that reply, and its words were not kept (an item of before). It is said, never guessed. */
const NotKeptEntrySchema = z.object({ kind: z.literal('not-kept'), round: z.number().int().min(1), by: z.string() });

const ItemTalkEntrySchema = z.discriminatedUnion('kind', [AnswerEntrySchema, ReplyEntrySchema, NotKeptEntrySchema]);
export type ItemTalkEntry = z.infer<typeof ItemTalkEntrySchema>;

/** A kind this reader does not know (a newer daemon's) is left out, never an error. */
export const ItemTalkSchema = z.object({
  entries: z.array(z.unknown()).transform(entries =>
    entries.flatMap(entry => {
      const read = ItemTalkEntrySchema.safeParse(entry);
      return read.success ? [read.data] : [];
    }),
  ),
  /** So many entries before the first one are not in this answer: together they would be too much for one read. */
  left: z.number().int().min(0),
  /** Before all of them there were more, whose words are gone ({@link MAX_KEPT_ANSWERS}). */
  older: z.boolean(),
});
export interface ItemTalk {
  readonly entries: readonly ItemTalkEntry[];
  readonly left: number;
  readonly older: boolean;
}
