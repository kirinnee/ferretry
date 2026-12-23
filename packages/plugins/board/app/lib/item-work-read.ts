/**
 * WHICH SPEC TEXT THIS DEVICE LAST READ, per machine and task, so "changed since you last read it here" has an older text to compare with: the
 * daemon carries the text of the CURRENT version only. Kept in the browser's own storage (a convenience of the reader, never a fact about the
 * task): a device that never read an older version shows nothing about changes. One browser holds several machines on one origin and each has
 * its own F1, so the machine is part of the name (`fy:board:item-work-spec:<daemon>:<task>`); no machine, no record. Only the last
 * {@link KEPT} tasks are kept, because each holds up to two texts and the storage is shared by the whole app.
 *
 * `noteRead` is the one call: it records that `read` is now on screen and answers the older text it should be compared with, which is the
 * last DIFFERENT, OLDER version this device read (so a reload of the same version keeps showing the same changes).
 */

import { localKey } from '@ferretry/app';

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
  removeItem(key: string): void;
}

/** How many tasks' copies a device keeps. */
export const KEPT = 20;

const OWNER = 'board';
const keyOf = (daemon: string, task: string): string => localKey(OWNER, 'item-work-spec', `${daemon}:${task}`);
const INDEX = localKey(OWNER, 'item-work-index');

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

/** Puts `key` last in the list of kept tasks and lets go of the oldest copies beyond {@link KEPT}. */
const keep = (keeper: ReadKeeper, key: string): void => {
  let list: string[] = [];
  try {
    const parsed: unknown = JSON.parse(keeper.getItem(INDEX) ?? '[]');
    list = Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    list = [];
  }
  list = [...list.filter(item => item !== key), key];
  for (const old of list.slice(0, Math.max(0, list.length - KEPT))) keeper.removeItem(old);
  keeper.setItem(INDEX, JSON.stringify(list.slice(-KEPT)));
};

export const noteRead = (
  keeper: ReadKeeper | null,
  daemon: string | undefined,
  task: string,
  read: SpecRead,
): SpecRead | null => {
  if (keeper === null || daemon === undefined || daemon === '') return null;
  const key = keyOf(daemon, task);
  let entry: Entry | null = null;
  try {
    entry = entryOf(keeper.getItem(key));
  } catch {
    return null;
  }
  if (entry !== null && entry.read.version === read.version) return entry.before;
  // An older version than the one already read (a spec that went back) compares with nothing and overwrites nothing.
  if (entry !== null && entry.read.version > read.version) return null;
  const next: Entry = { read, before: entry === null ? null : entry.read };
  try {
    keeper.setItem(key, JSON.stringify(next));
    keep(keeper, key);
  } catch {
    // A full or refused store only costs the comparison next time.
  }
  return next.before;
};
