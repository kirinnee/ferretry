/** The generated ruling-#40 family (`nestedFamily`) as a blocking run reads it: built once, and sampled unless `FY_TEST_FULL=1`. */
import { type NestedCase, nestedFamily } from '../../../../std/tests/support/command-line-family.ts';
import { blockingSample } from './blocking-sample.ts';

const FULL_NESTED_FAMILY = nestedFamily();

/** What a case is made of: secret or control, the word that holds it, how many words, and what stays shown. */
export const nestedAxes = (family: NestedCase): readonly string[] => [
  `secret=${String(family.secret)}`,
  `at=${String(family.at)}`,
  `words=${String(family.words.length)}`,
  ...family.kept.map(kept => `kept=${kept}`),
];

/** Every distinct kind of case (secret or control, the word that holds it, how many words, what stays shown) is read at least once. */
export const BLOCKING_NESTED_FAMILY: readonly NestedCase[] = blockingSample(
  FULL_NESTED_FAMILY,
  family => `${String(family.secret)}|${String(family.at)}|${String(family.words.length)}|${family.kept.join(',')}`,
  nestedAxes,
);

export { FULL_NESTED_FAMILY };
