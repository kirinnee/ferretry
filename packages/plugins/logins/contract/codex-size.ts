/**
 * How big a Codex PRO login is, said by the person. OpenAI states Pro as "5x or 20x" of Plus and nothing a login says tells which, so
 * the size is a question asked ONCE per login (`5`, `20`, or `unknown`: "I do not know", an answer that keeps the login counted apart
 * and is asked no more). It is a plain setting of the login's file: it loosens nothing, so it applies at once for anyone who may
 * configure logins. Kept out of `wire.ts` so that file stays under its declared size.
 */
import { NonEmptyStringSchema } from '@ferretry/std';
import { z } from 'zod';

/** What the person said: 5 or 20 times a Plus week, or that they do not know. Nothing else is taken. */
export const CodexSizeSchema = z.union([z.literal(5), z.literal(20), z.literal('unknown')]);
export type CodexSize = z.infer<typeof CodexSizeSchema>;

/** The answer in a login's file; absent: not asked yet. */
export const CodexSizeFileSchema = CodexSizeSchema.optional();

/** The answer on a login's view; absent: not asked yet (or not a Codex login). */
export const CodexSizeViewSchema = CodexSizeSchema.optional();

/** Say the size of a Codex Pro login (`size`), or take the answer away (`null`: ask again). */
export const CodexSizeChangeSchema = z.strictObject({
  kind: z.literal('login.codex-size'),
  id: NonEmptyStringSchema,
  size: CodexSizeSchema.nullable(),
});

/** The plan words a Codex login's own tool states and we know: another one of these, really read, takes the stored Pro size away. */
export const CODEX_PLAN_WORDS = ['free', 'go', 'plus', 'pro', 'team', 'business', 'enterprise', 'edu'] as const;

/** Whether a plan word read from a login is one we know and is NOT Pro: an absent word, Pro and a word we do not know are not. */
export const isOtherKnownCodexPlan = (word: string | undefined): boolean => {
  const lower = word?.toLowerCase();
  return lower !== undefined && lower !== 'pro' && (CODEX_PLAN_WORDS as readonly string[]).includes(lower);
};
