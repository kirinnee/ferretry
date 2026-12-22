/** The generated ruling-#40 family (`nestedFamily`) as a blocking run reads it: built once, and sampled unless `FY_TEST_FULL=1`. */
import { type NestedCase, nestedFamily } from '../../../../std/tests/support/command-line-family.ts';
import { blockingSample } from './blocking-sample.ts';

/** Every distinct kind of case (secret or control, the word that holds it, how many words, what stays shown) is read at least once. */
export const BLOCKING_NESTED_FAMILY: readonly NestedCase[] = blockingSample(
  nestedFamily(),
  family => `${String(family.secret)}|${String(family.at)}|${String(family.words.length)}|${family.kept.join(',')}`,
);
