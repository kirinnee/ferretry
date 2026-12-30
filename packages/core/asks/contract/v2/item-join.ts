/**
 * JOINING AGENDA ITEMS (the owner, 2026-12-29: "allow them to ... merge"): `POST /v1/agendas/:id/merge` joins the items named in the body INTO
 * the item `:id`, and `POST /v1/agendas/:id/unmerge` takes a join of `:id` back. Strict, since it is written.
 * Who may: the owner, a lead for its own items and those of the ferrets below it, a helper for its own (the daemon decides; a ferret always says why).
 */
import { z } from 'zod';
import { splitBurst } from './agenda-reply.ts';
import { AskIdSchema } from './ids.ts';
import { cutAddedPart } from './reply-part.ts';

/** The most items one call joins. */
const ITEM_JOIN_LIMIT = 20;
/** The longest reason a join carries (the same line a join of topics carries). */
const ITEM_JOIN_WHY_LIMIT = 400;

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

/**
 * What the owner says on the number of a joined item stands on the item it went to: this line of the program, then only what they typed, at the same
 * instant. One shape for who writes it (Asks) and who must not take those words for words about THAT item (the Board): they were said about another.
 */
export const saidOnJoinedHead = (reference: string, pressed?: string): string =>
  pressed === undefined
    ? `The owner wrote on ${reference}, which was joined into this item:`
    : `The owner answered ${reference}, which was joined into this item (no answer to this one): ${pressed}`;
const SAID_ON_JOINED = /^The owner (?:wrote on|answered) \^A[1-9]\d*, which was joined into this item\b/u;

/** The lines of an item without the ones that were said on the number of an item joined into it. */
export const withoutSaidOnJoined = <T extends { readonly who: string; readonly text: string; readonly at: string }>(
  lines: readonly T[],
): readonly T[] => {
  const heads = lines.filter(line => line.who === 'daemon' && SAID_ON_JOINED.test(line.text));
  const at = new Set(heads.map(line => line.at));
  return lines.filter(line => !at.has(line.at));
};

/** What the title of a joined item ends with in the reply its words reach a ferret as. */
export const joinedIntoMark = (reference: string): string => ` (joined into ${reference})`;
const REPLY_ON_JOINED =
  /^The owner (?:answered|dismissed|wrote about) \^A[1-9]\d* \([^\n]* \(joined into \^A[1-9]\d*\)\)/u;

/**
 * A turn of several messages without the replies that were given on the number of a joined item: they are about that item, and about no other work. What
 * stands behind such a reply (the next message of the turn) stays; where the reply has no end of ours to tell it by, it goes with the reply.
 */
export const withoutRepliesOnJoined = (turn: string): string =>
  splitBurst(turn.trim())
    .map(piece => (REPLY_ON_JOINED.test(piece) ? (cutAddedPart(piece).after ?? '') : piece))
    .filter(piece => piece !== '')
    .join('\n\n');
