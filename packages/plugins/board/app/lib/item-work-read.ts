/**
 * WHICH SPEC TEXT THIS DEVICE LAST READ, per task, so "what changed since the last one" has an older text to compare with: the daemon carries
 * the text of the CURRENT version only. Kept in the browser's own storage (a convenience of the reader, never a fact about the task): a device
 * that never read an older version simply shows no changes. Names and text of tasks only; no secret, no owner setting.
 *
 * `noteRead` is the one call: it records that `read` is now on screen and answers the older text it should be compared with, which is the
 * last DIFFERENT, OLDER version this device read (so a reload of the same version keeps showing the same changes).
 */

export interface SpecRead {
  readonly version: number;
  readonly markdown: string;
}

interface Entry {
  readonly read: SpecRead;
  readonly before: SpecRead | null;
}

/** The part of `Storage` this file uses, so a suite passes a map and a device without storage passes nothing. */
export interface ReadKeeper {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const keyOf = (task: string): string => `fy-board:item-work:spec:${task}`;

const isRead = (value: unknown): value is SpecRead => {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return Number.isInteger(candidate.version) && typeof candidate.markdown === 'string';
};

const entryOf = (raw: string | null): Entry | null => {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const { read, before } = parsed as { read?: unknown; before?: unknown };
    if (!isRead(read)) return null;
    return { read, before: isRead(before) ? before : null };
  } catch {
    return null;
  }
};

/** The keeper this browser has, or none (a private window, a test without a DOM). */
export const browserKeeper = (): ReadKeeper | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
};

export const noteRead = (keeper: ReadKeeper | null, task: string, read: SpecRead): SpecRead | null => {
  if (keeper === null) return null;
  let entry: Entry | null = null;
  try {
    entry = entryOf(keeper.getItem(keyOf(task)));
  } catch {
    return null;
  }
  if (entry !== null && entry.read.version === read.version) return entry.before;
  // An older version than the one already read (a spec that went back) compares with nothing and overwrites nothing.
  if (entry !== null && entry.read.version > read.version) return null;
  const next: Entry = { read, before: entry === null ? null : entry.read };
  try {
    keeper.setItem(keyOf(task), JSON.stringify(next));
  } catch {
    // A full or refused store only costs the comparison next time.
  }
  return next.before;
};
