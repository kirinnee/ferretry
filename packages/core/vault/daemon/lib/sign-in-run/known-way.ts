import {
  askedAtOnce,
  SignInWaySchema,
  type CodeSource,
  type SignInAskedValue,
  type SignInCard,
  type SignInPageStep,
  type SignInWayStep,
} from '../../../contract/index.ts';
import type { HeldRole } from './holder.ts';

/**
 * A KNOWN WAY, ASKED AT ONCE (docs/input-requests.md, "A sign-in is one request: a known way"). When the way Accounts kept for a
 * start begins at the very step the page is at, the owner is asked for every box of it in ONE card, and each value is taken for
 * the address of ITS OWN step. This file only decides; it holds no value and never reads a page. The run applies it.
 *
 * Why so strict: a value typed at the wrong place is a password given away. A step of the way is the next one only when its
 * address is the same string and its kind the same; anything else lets the plan go and the run asks step by step from there.
 */

/** One sign-in's plan along a kept way. `pos` is the way step the page is at now. */
export interface KnownPlan {
  readonly steps: readonly SignInWayStep[];
  /** Every box asked at once, in the order of the steps. */
  readonly asked: readonly SignInAskedValue[];
  pos: number;
  /** The owner has pressed Send on the card that asked everything: nothing is asked at once any more. */
  pressed: boolean;
}

/**
 * The plan for a sign-in that begins at `first`, or `undefined` (today's step by step): the way must be a valid one, its first
 * step the page's step (the same origin string and the same kind) and `askedAtOnce` must answer for its steps.
 */
export function planOf(
  way: unknown,
  start: string,
  first: { readonly origin: string; readonly kind: SignInPageStep['kind'] },
): KnownPlan | undefined {
  const parsed = SignInWaySchema.safeParse(way);
  if (!parsed.success || parsed.data.start !== start) return undefined;
  const steps = parsed.data.steps;
  const head = steps[0];
  if (head === undefined || head.origin !== first.origin || head.kind !== first.kind) return undefined;
  const asked = askedAtOnce(steps);
  return asked === undefined ? undefined : { steps, asked, pos: 0, pressed: false };
}

/**
 * Which step of the way the page is at: the first one AFTER the step it was at, with the same origin and kind. A step of the
 * way that never came is skipped (the site asked for less this time). `-1`: this is not the next step of the way, whatever
 * else it is (another address, another kind, an earlier step, a step the way does not have).
 */
export function nextStepOf(
  plan: KnownPlan,
  at: { readonly origin: string; readonly kind: SignInPageStep['kind'] },
): number {
  for (let index = plan.pos + 1; index < plan.steps.length; index += 1) {
    const step = plan.steps[index] as SignInWayStep;
    if (step.origin === at.origin && step.kind === at.kind) return index;
  }
  return -1;
}

/** The address a value of `role` is taken for: the step of the way that asks for it. */
export function originOf(plan: KnownPlan, role: HeldRole): string | undefined {
  return plan.asked.find(each => each.role === role)?.origin;
}

/** Where the code comes from when it is asked at once: always the app (`askedAtOnce` asks no other code up front). */
export function codeFromOf(plan: KnownPlan): CodeSource | undefined {
  return plan.steps.find(step => step.kind === 'code')?.codeFrom;
}

/** The steps of the way still ahead of the page, for the card: they stand as `next`. */
export function rowsAhead(plan: KnownPlan): SignInCard['steps'] {
  return plan.steps.slice(plan.pos + 1).map(step => ({ origin: step.origin, kind: step.kind, state: 'next' as const }));
}
