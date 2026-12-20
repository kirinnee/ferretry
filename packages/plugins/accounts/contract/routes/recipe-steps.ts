import { z } from 'zod';
import { RecipeOriginSchema } from './login-recipes.ts';

/**
 * THE ORDER A RECIPE HAS SEEN ITS STEPS IN (W1-16, docs/input-requests.md "The recipe reads each step"): which kind of step
 * the page was at, on which exact origin, in what order. It holds NO value and no page text: a kind from a closed list and the
 * origin the live page was on. A consent screen's asked-for lines are kept apart (`asks`), and only the owner's own approval
 * writes them, so a screen that asks for more later never widens itself.
 */
export const RECIPE_STEPS_MAX = 12;
const RECIPE_ASKS_MAX = 20;
const RECIPE_ASK_MAX_LENGTH = 120;

const RecipeStepKindSchema = z.enum(['username', 'password', 'login', 'code', 'picker', 'consent']);
export type RecipeStepKind = z.infer<typeof RecipeStepKindSchema>;

const RecipeStepSchema = z.strictObject({
  origin: RecipeOriginSchema,
  kind: RecipeStepKindSchema,
  /** A consent step only: the lines the owner approved the screen asking for (normalised: lower case, one-spaced). */
  asks: z.array(z.string().min(1).max(RECIPE_ASK_MAX_LENGTH)).max(RECIPE_ASKS_MAX).optional(),
});
export type RecipeStep = z.infer<typeof RecipeStepSchema>;

export const RecipeStepsSchema = z.array(RecipeStepSchema).max(RECIPE_STEPS_MAX);

/**
 * The order after seeing a step: a step (same kind, same origin) the recipe already has changes nothing, a new one is added
 * after the last, and the newest {@link RECIPE_STEPS_MAX} are kept. Never writes `asks`: an approved list is the owner's.
 */
export function recordStep(
  order: readonly RecipeStep[],
  seen: { readonly origin: string; readonly kind: RecipeStepKind },
): readonly RecipeStep[] {
  if (order.some(step => step.origin === seen.origin && step.kind === seen.kind)) return order;
  return [...order, { origin: seen.origin, kind: seen.kind }].slice(-RECIPE_STEPS_MAX);
}

/** The asked-for lines a consent screen shows that the recipe has NOT recorded; none means it asks for nothing new. */
export function consentExceeds(recorded: readonly string[] | undefined, asks: readonly string[]): readonly string[] {
  const known = new Set(recorded ?? []);
  return asks.filter(line => !known.has(line));
}
