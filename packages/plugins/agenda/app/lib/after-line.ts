/** WHAT HAPPENS AFTER THE ANSWER, as one line above the buttons ("Then: I install it."); nothing when the words say that nothing does. */

/** Whole sentences that say nothing happens: what a ferret writes when the field must hold something. */
const SAYS_NOTHING =
  /^(?:(?:there is |there's )?nothing(?: more| else| further)?(?: happens| changes| to do| needed| is needed| follows| is asked of you(?:: it is finished)?)?(?: after (?:this|that))?|no more|no change|no further action|none|n\/?a|not[- ]needed|-+|–|—)$/iu;

export const afterLine = (after: string | undefined): string | undefined => {
  const text = after?.trim() ?? '';
  return text === '' || SAYS_NOTHING.test(text.replace(/[\s.!…]+$/u, '')) ? undefined : `Then: ${text}`;
};
