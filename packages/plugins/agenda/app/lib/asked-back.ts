import { z } from 'zod';

/**
 * WHAT THE OWNER ASKED BACK ON AN ITEM, as its read says it (`asked`, beside `agenda`; Asks, `daemon/lib/topics/asked-back.ts`). A key the page reads by this
 * small schema of its own: a daemon that does not say it gives nothing, and the item is drawn as it always was. A shape that does not fit is no key at all.
 */
const WordsAt = z.object({ words: z.string(), at: z.string() });

const AskedBackSchema = z.object({
  words: z.string().min(1),
  at: z.string(),
  count: z.number().int().min(1),
  earlier: z.array(WordsAt).optional(),
  answer: z
    .object({
      by: z.string(),
      name: z.string().optional(),
      words: z.string(),
      at: z.string(),
      lost: z.literal(true).optional(),
      stopped: z.literal(true).optional(),
    })
    .optional(),
});
export type AskedBack = z.infer<typeof AskedBackSchema>;

/** The question back that stands on a read item, or `undefined`. */
export const askedBackOf = (read: unknown): AskedBack | undefined => {
  const found = AskedBackSchema.safeParse((read as { readonly asked?: unknown } | null | undefined)?.asked);
  return found.success ? found.data : undefined;
};
