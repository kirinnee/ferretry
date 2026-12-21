import { RECIPE_STEPS_MAX, type RecipeLimits, type RecipeStep, type RecipeStepKind } from './login-recipes.ts';

/**
 * THE ORDER A RECIPE HAS SEEN ITS STEPS IN (W1-16, docs/input-requests.md "The recipe reads each step"). The schemas live with
 * the recipe's other wire shapes (`login-recipes.ts`); this is the pure rule for folding what a run read into the order.
 */

/** A step as a run read it: where, what kind, and for a consent screen the lines it asked for (normalised). */
export interface SeenStep {
  readonly origin: string;
  readonly kind: RecipeStepKind;
  readonly asks?: readonly string[];
  readonly limits?: RecipeLimits;
}

/** The asked-for lines a consent screen shows that the recipe has NOT recorded; none means it asks for nothing new. */
export function consentExceeds(recorded: readonly string[] | undefined, asks: readonly string[]): readonly string[] {
  const known = new Set(recorded ?? []);
  return asks.filter(line => !known.has(line));
}

/**
 * The order a PROPOSAL would write after a run: a step (same kind, same origin) the recipe already has changes nothing, a new
 * one is added after the last (the newest 12 are kept), and a consent screen that asked for more than was
 * recorded carries the larger list for the owner to approve. `undefined`: the run saw nothing new, so there is nothing to
 * propose. The result is a proposal for the owner and is never applied by itself.
 */
export function proposedOrder(
  order: readonly RecipeStep[] | undefined,
  seen: readonly SeenStep[],
): readonly RecipeStep[] | undefined {
  let next: readonly RecipeStep[] = order ?? [];
  let changed = false;
  for (const step of seen) {
    const at = next.findIndex(each => each.origin === step.origin && each.kind === step.kind);
    const asks = step.kind === 'consent' ? [...new Set(step.asks ?? [])] : undefined;
    const limits = step.kind === 'password' || step.kind === 'login' ? step.limits : undefined;
    if (at === -1) {
      next = [
        ...next,
        {
          origin: step.origin,
          kind: step.kind,
          ...(asks === undefined ? {} : { asks }),
          ...(limits === undefined ? {} : { limits }),
        },
      ].slice(-RECIPE_STEPS_MAX);
      changed = true;
    } else if (limits !== undefined && JSON.stringify(limits) !== JSON.stringify(next[at]?.limits)) {
      next = next.map((each, index) => (index === at ? { ...each, limits } : each));
      changed = true;
    } else if (asks !== undefined && consentExceeds(next[at]?.asks, asks).length > 0) {
      const merged = [...new Set([...(next[at]?.asks ?? []), ...asks])];
      next = next.map((each, index) => (index === at ? { ...each, asks: merged } : each));
      changed = true;
    }
  }
  return changed ? next : undefined;
}

/** The recipe text for an order when the sign-in has none: its kinds in order, in plain words (no value, no page text). */
export const stepsRecipe = (order: readonly RecipeStep[]): string =>
  `Signs in step by step: ${order.map(step => step.kind).join(', then ')}.`;

/** One step as the owner reads it on a proposal: its kind, exact origin and, for consent, every line it may ask for. */
export const stepWords = (step: RecipeStep): string =>
  `${step.kind} at ${step.origin}${step.asks === undefined ? '' : ` (may ask for: ${step.asks.join('; ')})`}`;

/** One step added to an order (same kind and origin once); never writes consent lines. */
export function recordStep(
  order: readonly RecipeStep[],
  seen: { readonly origin: string; readonly kind: RecipeStepKind },
): readonly RecipeStep[] {
  if (order.some(step => step.origin === seen.origin && step.kind === seen.kind)) return order;
  return [...order, { origin: seen.origin, kind: seen.kind }].slice(-RECIPE_STEPS_MAX);
}
