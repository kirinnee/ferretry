import { z } from 'zod';
import { AskRowSchema } from './find.ts';

/**
 * One open item of a ferret as its list names it: the row the Agenda's own list for that ferret draws, without the parts only a page needs. The ferret is
 * `from` when it raised the item itself; an item of the program is about the ferret and names none.
 */
const OpenItemSchema = z.object(
  AskRowSchema.pick({
    id: true,
    type: true,
    title: true,
    waiting: true,
    snoozedUntil: true,
    from: true,
    raisedBy: true,
    at: true,
  }).shape,
);
export type OpenItem = z.infer<typeof OpenItemSchema>;

/** What `GET /v1/ferrets/:ferretId/agenda?list=open` answers: every open item of the ferret, oldest first, and how many of them wait or are put off. */
export const OpenItemsSchema = z.strictObject({
  items: z.array(OpenItemSchema),
  open: z.number().int().nonnegative(),
  putOff: z.number().int().nonnegative(),
});
export type OpenItems = z.infer<typeof OpenItemsSchema>;
