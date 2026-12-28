/**
 * Reads a list a few at a time instead of all at once: a page of a hundred rows read at once takes a hundred calls to the database in the same
 * moment, and every other read on the machine (a ferret's own `fy agenda all` among them) waits behind it. Order and answer stay those of `map`.
 */
export const inBatches = async <Item, Answer>(
  items: readonly Item[],
  size: number,
  each: (item: Item) => Promise<Answer>,
): Promise<Answer[]> => {
  const answers: Answer[] = [];
  for (let at = 0; at < items.length; at += size)
    answers.push(...(await Promise.all(items.slice(at, at + size).map(each))));
  return answers;
};
