import { z } from 'zod';

/**
 * WHAT THE OWNER ASKED BACK ON AN ITEM, as its read says it (`asked`, beside `agenda`; Asks, `daemon/lib/topics/asked-back.ts`). A key the page reads by this
 * small schema of its own: a daemon that does not say it gives nothing, and the item is drawn as it always was. A shape that does not fit is no key at all.
 */
const WordsAt = z.object({ words: z.string(), at: z.string() });
const AnswerRead = z.object({
  by: z.string(),
  name: z.string().optional(),
  words: z.string(),
  at: z.string(),
  wrote: z.literal(true).optional(),
});

const AskedBackSchema = z.object({
  words: z.string().min(1),
  at: z.string(),
  count: z.number().int().min(1),
  /** The older questions, newest first, each with the answer of its own place when the ferret gave it. */
  earlier: z.array(WordsAt.extend({ answer: AnswerRead.optional() })).optional(),
  answer: z
    .object({
      by: z.string(),
      name: z.string().optional(),
      words: z.string(),
      at: z.string(),
      lost: z.literal(true).optional(),
      wrote: z.literal(true).optional(),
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
