/** Deeper than any entry is. What a tool was called with is a ferret's own, and may be nested as deep as its row is long. */
const DEEPEST = 50;

/**
 * Do two entries say the same? They are plain data. The words of a row that did not change are the same string, so a long one costs nothing.
 * What is nested deeper than {@link DEEPEST} is called changed: it is drawn again, which is always right.
 */
export const sameEntry = (a: unknown, b: unknown, depth = 0): boolean => {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || depth > DEEPEST) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const [left, right] = [a as Record<string, unknown>, b as Record<string, unknown>];
  const names = Object.keys(left);
  return (
    names.length === Object.keys(right).length &&
    names.every(name => Object.hasOwn(right, name) && sameEntry(left[name], right[name], depth + 1))
  );
};
