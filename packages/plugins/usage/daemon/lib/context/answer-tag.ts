import { createHash } from 'node:crypto';
import type { AnalyticsPricingRate } from '../../../contract/index.ts';

/**
 * THE TAG OF AN ANSWER (`ETag`): an opaque, quoted hash of everything the answer stands on EXCEPT THE CLOCK, so a request that
 * names it can be answered `304` before anything is folded, assembled or written. Equal tags mean equal answers (but for
 * `computedAt` and what only the clock moves); a tag says nothing about sizes, names or ferrets.
 *
 * It is made only from a state that is already at rest (every fold read to the end of an unmoved file), so the answer built
 * from it is the answer the tag names. Bump {@link ANSWER_TAG_VERSION} whenever what an answer says changes.
 */
export const ANSWER_TAG_VERSION = 1;

export const tagOf = (parts: readonly unknown[]): string =>
  `"${createHash('sha256')
    .update(JSON.stringify([ANSWER_TAG_VERSION, ...parts]))
    .digest('base64url')
    .slice(0, 32)}"`;

/** What the price catalog says, hashed once per list the daemon hands out. */
const priced = new WeakMap<readonly AnalyticsPricingRate[], string>();
export const ratesStamp = (rates: readonly AnalyticsPricingRate[]): string => {
  const known = priced.get(rates);
  if (known !== undefined) return known;
  const made = createHash('sha256').update(JSON.stringify(rates)).digest('base64url');
  priced.set(rates, made);
  return made;
};
