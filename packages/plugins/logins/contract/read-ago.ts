/**
 * "Read 3 days ago": how old a login's usage reading is, in the words Logins' own page says it and every other
 * surface that shows the same age (the composer's usage sheet) must use. Said once a reading is an hour old, because
 * nobody reads the quota of a login that does no work; `null` is "say nothing" (no time, or a reading under an hour old).
 */
export const usageReadAgo = (at: string | undefined, nowMs: number): string | null => {
  const read = at === undefined ? Number.NaN : Date.parse(at);
  const hours = Number.isNaN(read) ? 0 : Math.floor((nowMs - read) / 3_600_000);
  if (hours < 1) return null;
  const count = hours < 24 ? hours : Math.floor(hours / 24);
  const unit = hours < 24 ? 'hour' : 'day';
  return `Read ${count} ${count === 1 ? unit : `${unit}s`} ago`;
};
