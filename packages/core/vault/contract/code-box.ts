import type { PageFieldFacts } from './targets.ts';

/**
 * WHICH BOX ON A PAGE IS THE ONE-TIME-CODE BOX, by what it is FOR (docs/input-requests.md, "When the target changes").
 * One pure rule with two readers: Browsers uses it to pick the box on a redrawn page, and the Vault uses it to prove that
 * the box it is handed is a code box of the same sign-in before it types. A box is scored, strongest reason first:
 *
 * 1. its purpose: `autocomplete="one-time-code"`;
 * 2. its role: the word its label, `name` or `id` says (code, otp, verification …), or the same label, `name` or `id` as the
 *    box the owner was shown (the shown box itself must be a code box, `isCodeBox`: purpose or a code word, never just a name);
 * 3. its attributes: a numeric `inputmode` and a code-sized `maxlength`, the same as the shown box's;
 * 4. its form: the same action as the shown box's form.
 *
 * Scores compare strongest tier first, so a box that is only the same shape never beats one that says it is a code box. A box
 * is a candidate at all only with a purpose or a role, never a password field, and only an `input`.
 */
export type PageFieldAttributes = PageFieldFacts['field'];

/** The score of one candidate against the box shown: one number per tier above, strongest first. */
export type CodeBoxScore = readonly [purpose: number, role: number, attributes: number, form: number];

/**
 * A word that says "this asks for a code": not a post, postal, zip or area code, a promo, coupon, invite or referral code, written
 * as one word (`zipcode`) or separated (`zip_code`, `promo-code`, `postal code`). A bare `token` is no such word (`csrf_token`).
 */
const CODE_WORD =
  /otp|2fa|mfa|passcode|verif|one.?time|authenticat|(?<!(?:post|postal|zip|area|country|promo|coupon|invite|referral)[_\-\s]?)code/iu;

const said = (attributes: PageFieldAttributes): readonly (string | undefined)[] => [
  attributes.label,
  attributes.name,
  attributes.id,
];

const numeric = (attributes: PageFieldAttributes): boolean =>
  attributes.inputmode === 'numeric' || attributes.inputmode === 'decimal';

const sized = (attributes: PageFieldAttributes): boolean => {
  const length = Number(attributes.maxlength);
  return Number.isInteger(length) && length >= 4 && length <= 8;
};

/** How well `candidate` is the code box the owner was shown (`shown`), or `undefined` when it cannot be one. */
export function codeBoxScore(shown: PageFieldAttributes, candidate: PageFieldAttributes): CodeBoxScore | undefined {
  if (candidate.tag !== 'input' || candidate.type === 'password') return undefined;
  const purpose = candidate.autocomplete === 'one-time-code' ? 1 : 0;
  const role = said(candidate).filter(
    (word, at) => word !== undefined && (CODE_WORD.test(word) || word === said(shown)[at]),
  ).length;
  if (purpose === 0 && role === 0) return undefined;
  const attributes =
    Number(numeric(candidate)) +
    Number(sized(candidate)) +
    Number(candidate.inputmode !== undefined && candidate.inputmode === shown.inputmode) +
    Number(candidate.maxlength !== undefined && candidate.maxlength === shown.maxlength);
  const form = Number(candidate.formAction !== undefined && candidate.formAction === shown.formAction);
  return [purpose, role, attributes, form];
}

/** Whether a box's label, `name` or `id` (a placeholder or aria-label is read into the label) says a code word. */
export const saysCode = (attributes: PageFieldAttributes): boolean =>
  said(attributes).some(word => word !== undefined && CODE_WORD.test(word));

/**
 * Whether `attributes` describe a code box by what it is FOR: an `input` that is not a password field and that is either
 * `autocomplete="one-time-code"` or says a code word in its label, `name` or `id`. It is never "the same as itself": an
 * `email` or `csrf_token` field is not a code box.
 */
export const isCodeBox = (attributes: PageFieldAttributes): boolean =>
  attributes.tag === 'input' &&
  attributes.type !== 'password' &&
  (attributes.autocomplete === 'one-time-code' || saysCode(attributes));

const compare = (left: CodeBoxScore, right: CodeBoxScore): number => {
  for (let tier = 0; tier < left.length; tier += 1) {
    const difference = (left[tier] as number) - (right[tier] as number);
    if (difference !== 0) return difference;
  }
  return 0;
};

/**
 * The candidates tied for the best score against the box shown; none when no candidate can be a code box. One is a clear
 * winner. Two or more are AMBIGUOUS: the caller shows them and types into none.
 */
export function bestCodeBoxes<T extends { readonly field: PageFieldAttributes }>(
  shown: PageFieldAttributes,
  candidates: readonly T[],
): T[] {
  const scored = candidates.flatMap(candidate => {
    const score = codeBoxScore(shown, candidate.field);
    return score === undefined ? [] : [{ candidate, score }];
  });
  const best = scored.reduce<CodeBoxScore | undefined>(
    (top, { score }) => (top === undefined || compare(score, top) > 0 ? score : top),
    undefined,
  );
  return scored
    .filter(({ score }) => best !== undefined && compare(score, best) === 0)
    .map(({ candidate }) => candidate);
}
