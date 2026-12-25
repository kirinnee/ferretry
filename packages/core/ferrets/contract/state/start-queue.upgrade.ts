/**
 * start-queue.json, format 1 → 2. The file kept the start options and a ferret's model check came along (`bypass`, `modelCheck`):
 * every format-1 file lacks both and reads the same, so the step only takes the stamped `format` off the body.
 */
export const upgradeStartQueueToFormat2 = (old: unknown): unknown => {
  if (typeof old !== 'object' || old === null || Array.isArray(old))
    throw new TypeError('start-queue.json is not an object');
  return Object.fromEntries(Object.entries(old).filter(([key]) => key !== 'format'));
};
