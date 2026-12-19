/** A value a test knows is there: the test fails with a sentence, not a TypeError, when it is not. */
export function must<T>(value: T | undefined | null, what = 'a value'): T {
  if (value === undefined || value === null) throw new Error(`the test expected ${what}`);
  return value;
}
