/**
 * "Nothing changed", for a page whose reads carry no tag (Time, Calls, Insights): the answer is the one it had, apart from the
 * moment the daemon computed it. Cheap enough at a read every few seconds; a held read says it with its 304 instead.
 */
const withoutClock = (answer: unknown): string =>
  JSON.stringify(answer, (key, value: unknown) => (key === 'computedAt' ? undefined : value));

export const sameAnswer = (a: unknown, b: unknown): boolean => a === b || withoutClock(a) === withoutClock(b);
