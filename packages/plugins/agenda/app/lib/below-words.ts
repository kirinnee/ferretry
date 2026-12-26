/** The quiet line under a long item's head: how many of its answers are still below what is on screen; nothing when all are in sight. */
export const belowWords = (below: number, all: number): string | undefined => {
  if (below <= 0) return undefined;
  if (below < all) return `${String(below)} more below`;
  return all === 1 ? 'Answer below' : `${String(all)} answers below`;
};
