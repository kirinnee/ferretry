/** `FY_TEST_FULL=1` (the nightly run) reads every shape of a generated family; the blocking run reads the sample below. */
export const FULL_RUN = process.env.FY_TEST_FULL === '1';

/**
 * The shapes a blocking run reads of a generated family: every third one, and the first of every `key` (the axes that
 * pick a different branch of the rule), so no key goes unread and every value of the other axes (line ending, indent,
 * outer block) still turns up. The whole family is read when `FY_TEST_FULL=1`.
 */
export function blockingSample<T>(family: readonly T[], keyOf: (shape: T) => string): readonly T[] {
  if (FULL_RUN) return family;
  const seen = new Set<string>();
  return family.filter((shape, at) => {
    const key = keyOf(shape);
    const first = !seen.has(key);
    seen.add(key);
    return first || at % 3 === 0;
  });
}
