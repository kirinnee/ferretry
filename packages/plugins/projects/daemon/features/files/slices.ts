/** Hands the event loop back, so that the daemon answers everybody else before the next slice of a long list. */
export type Breathe = () => Promise<void>;

/** Runs `work` over `0…count` in slices of `size`, with the daemon's turn between two of them (none for a short list). */
export async function inSlices(
  count: number,
  size: number,
  breathe: Breathe,
  work: (from: number, to: number) => void,
): Promise<void> {
  for (let from = 0; from < count; from += size) {
    if (from > 0) await breathe();
    work(from, Math.min(count, from + size));
  }
}

/**
 * `rows` in `order`, exactly as `Array.sort` leaves a copy of them (equal rows keep their places), `size` rows at a time:
 * sorting a hundred thousand names in one go holds every other answer of the daemon. Sorted runs of `size` rows are merged
 * two by two, a row of the earlier run before its equal in the later one.
 */
export async function sortedInSlices<Row>(
  rows: readonly Row[],
  size: number,
  breathe: Breathe,
  order: (left: Row, right: Row) => number,
): Promise<Row[]> {
  let runs: Row[] = [];
  await inSlices(rows.length, size, breathe, (from, to) => {
    for (const row of rows.slice(from, to).sort(order)) runs.push(row);
  });
  for (let width = size; width < rows.length; width *= 2) {
    const next: Row[] = [];
    let left = 0;
    let right = width;
    const read = runs;
    await inSlices(rows.length, size, breathe, (from, to) => {
      for (let at = from; at < to; at += 1) {
        const pair = at - (at % (width * 2));
        if (at === pair) {
          left = pair;
          right = pair + width;
        }
        const middle = Math.min(rows.length, pair + width);
        const end = Math.min(rows.length, pair + width * 2);
        const takeLeft = right >= end || (left < middle && order(read[left] as Row, read[right] as Row) <= 0);
        next.push(read[takeLeft ? left++ : right++] as Row);
      }
    });
    runs = next;
  }
  return runs;
}
