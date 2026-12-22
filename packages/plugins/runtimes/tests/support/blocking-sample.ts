/** `FY_TEST_FULL=1` (the nightly run) reads every shape of a generated family; the blocking run reads the sample below. */
export const FULL_RUN = process.env.FY_TEST_FULL === '1';

/** One shape in this many beyond the coverage picks: the nightly full run reads them all, and no key or axis value goes unread by construction. */
const EVERY = 40;

/** A fixed scramble of an index: a pick by it cannot line up with the size of any axis the way `index % 3` can. */
const scrambled = (index: number): number => {
  let h = index | 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  return (h ^ (h >>> 16)) >>> 0;
};

/**
 * The shapes a blocking run reads of a generated family: about one in forty beyond those, picked by a scrambled index, the first of
 * every `key` (the axes that pick a different branch of the rule), and the first shape that carries each value of each
 * axis (`axesOf` names every axis value of a shape, as `name=value`), so no key and no axis value goes unread by
 * construction; {@link unreadAxisValues} checks it. The whole family is read when `FY_TEST_FULL=1`.
 */
export function blockingSample<T>(
  family: readonly T[],
  keyOf: (shape: T) => string,
  axesOf: (shape: T) => readonly string[],
): readonly T[] {
  if (FULL_RUN) return family;
  const keys = new Set<string>();
  const values = new Set<string>();
  return family.filter((shape, at) => {
    const key = keyOf(shape);
    const fresh = [...(keys.has(key) ? [] : [key]), ...axesOf(shape).filter(value => !values.has(value))];
    keys.add(key);
    for (const value of axesOf(shape)) values.add(value);
    return fresh.length > 0 || scrambled(at) % EVERY === 0;
  });
}

/** Every `name=value` of an axis of the whole `family` that no shape of the `sample` carries: none, for a sample to be trusted. */
export function unreadAxisValues<T>(
  family: readonly T[],
  sample: readonly T[],
  axesOf: (shape: T) => readonly string[],
): readonly string[] {
  const read = new Set(sample.flatMap(shape => axesOf(shape)));
  return [...new Set(family.flatMap(shape => axesOf(shape)))].filter(value => !read.has(value));
}

/** The `name=value` of every axis a shape was built from, for {@link blockingSample}. */
export const axesOf = (axes: Readonly<Record<string, unknown>>): readonly string[] =>
  Object.entries(axes).map(([name, value]) => `${name}=${JSON.stringify(value)}`);
