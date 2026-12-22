/** How far apart two shrunk pictures of a specimen are: the arithmetic `tests/unit/style-pairs.test.ts` judges. A cell counts as drawn when it is this far from the specimen's own ground (the commonest grey). */
const INK = 6;

const ground = (grid: readonly number[]): number => {
  const counts = new Map<number, number>();
  for (const level of grid) counts.set(level, (counts.get(level) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
};

/** How far apart two shrunk pictures are, over the cells either one draws on (0 identical). Pure, total. */
export function lookDistance(greyA: readonly number[], greyB: readonly number[]): number {
  const groundA = ground(greyA);
  const groundB = ground(greyB);
  let total = 0;
  let drawn = 0;
  for (let i = 0; i < Math.min(greyA.length, greyB.length); i += 1) {
    const x = greyA[i] ?? 0;
    const y = greyB[i] ?? 0;
    if (Math.abs(x - groundA) < INK && Math.abs(y - groundB) < INK) continue;
    drawn += 1;
    total += Math.abs(x - y);
  }
  return drawn === 0 ? 0 : total / drawn;
}
