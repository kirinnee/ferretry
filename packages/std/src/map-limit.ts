/**
 * `items.map(work)` with at most `limit` running at once, the results in INPUT order. The one bounded-parallel map: a
 * boot that reads 10,000 records one by one is slow, and `Promise.all` over all of them opens 10,000 files together.
 * The first failure rejects the call and nothing more is started after it (work already running finishes unobserved).
 */
export async function mapLimit<Item, Result>(
  items: readonly Item[],
  limit: number,
  work: (item: Item, index: number) => Promise<Result>,
): Promise<Result[]> {
  if (!Number.isInteger(limit) || limit < 1)
    throw new RangeError(`mapLimit: limit must be a positive whole number, got ${String(limit)}`);
  const results: Result[] = new Array<Result>(items.length);
  let next = 0;
  let failed = false;
  const lane = async (): Promise<void> => {
    while (!failed) {
      const at = next++;
      if (at >= items.length) return;
      try {
        results[at] = await work(items[at] as Item, at);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return results;
}
