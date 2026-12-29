/**
 * WHICH SPEC TEXT THIS DEVICE LAST READ, per machine and task, so "changed since you last read it here" has an older text to compare with: the
 * daemon carries the text of the CURRENT version only. Kept in the browser's own storage (a convenience of the reader, never a fact about the
 * task): a device that never read an older version shows nothing about changes. One browser holds several machines on one origin and each has
 * its own F1, so the machine is part of the name (`fy:board:item-work-spec:<daemon>:<task>`); no machine, no record. Only the last
 * {@link KEPT} tasks are kept, because each holds up to two texts and the storage is shared by the whole app.
 *
 * `noteRead` is the one call: it records that `read` is now on screen and answers the older text it should be compared with, which is the
 * last DIFFERENT, OLDER version this device read (so a reload of the same version keeps showing the same changes).
 *
 * `noteEnd` records that the END of that very text was in sight. Only then does the tab say "you read this version", and only then does its yes
 * stand open at once the next time.
 */

import { localKey } from '@ferretry/app';

export interface SpecRead {
  readonly version: number;
  readonly markdown: string;
}

interface Entry {
  readonly read: SpecRead;
  readonly before: SpecRead | null;
  /** The end of `read` was in sight; absent while it was only opened. */
  readonly end?: true;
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
    const { read, before, end } = parsed as { read?: unknown; before?: unknown; end?: unknown };
    if (!isRead(read)) return null;
    return { read, before: isRead(before) ? before : null, ...(end === true ? { end } : {}) };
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

interface Index {
  readonly list: readonly string[];
  /** A copy was ever let go (or the list cannot be read): "never read here" can no longer be told from "read, then dropped". */
  readonly dropped: boolean;
}

const indexOf = (keeper: ReadKeeper): Index => {
  let raw: string | null = null;
  try {
    raw = keeper.getItem(INDEX);
  } catch {
    return { list: [], dropped: true };
  }
  if (raw === null) return { list: [], dropped: false };
  try {
    const parsed = JSON.parse(raw) as { list?: unknown; dropped?: unknown } | null;
    const list = Array.isArray(parsed?.list)
      ? parsed.list.filter((item): item is string => typeof item === 'string')
      : null;
    return list === null ? { list: [], dropped: true } : { list, dropped: parsed?.dropped === true };
  } catch {
    return { list: [], dropped: true };
  }
};

/** Puts `key` last in the list of kept tasks and lets go of the oldest copies beyond {@link KEPT}, remembering that some were let go. */
const keep = (keeper: ReadKeeper, key: string): void => {
  const known = indexOf(keeper);
  const list = [...known.list.filter(item => item !== key), key];
  const over = list.slice(0, Math.max(0, list.length - KEPT));
  for (const old of over) keeper.removeItem(old);
  keeper.setItem(INDEX, JSON.stringify({ list: list.slice(-KEPT), dropped: known.dropped || over.length > 0 }));
};

/**
 * What this device knew of the spec when it was drawn, so the tab only says what is true:
 *  - `first`   it never read this task's spec here;
 *  - `again`   THIS version was opened here before (`before` is the older copy it was compared with then, if there was one), and with `end` this
 *              very text was read to its end;
 *  - `newer`   it read an older version here: `before` is that copy;
 *  - `none`    nothing is known (no storage, no machine, a record it cannot read, or a version older than the one read): the tab says nothing.
 */
export type ReadNote =
  | { readonly kind: 'first' }
  | { readonly kind: 'again'; readonly before: SpecRead | null; readonly end?: true }
  | { readonly kind: 'newer'; readonly before: SpecRead }
  | { readonly kind: 'none' };

const NONE: ReadNote = { kind: 'none' };

export const noteRead = (
  keeper: ReadKeeper | null,
  daemon: string | undefined,
  task: string,
  read: SpecRead,
): ReadNote => {
  if (keeper === null || daemon === undefined || daemon === '') return NONE;
  const key = keyOf(daemon, task);
  let entry: Entry | null = null;
  try {
    entry = entryOf(keeper.getItem(key));
  } catch {
    return NONE;
  }
  if (entry !== null && entry.read.version === read.version) {
    // Opening the same version again still counts for the tasks kept.
    try {
      keep(keeper, key);
    } catch {
      // A refused store costs only the order of the kept tasks.
    }
    const whole = entry.end === true && entry.read.markdown === read.markdown;
    return { kind: 'again', before: entry.before, ...(whole ? { end: true } : {}) };
  }
  // An older version than the one already read (a spec that went back) says nothing and overwrites nothing.
  if (entry !== null && entry.read.version > read.version) return NONE;
  // "First time" is said only when it is KNOWN: once a copy was let go (or the list cannot be read), a task with no copy may have been read.
  const mayHaveBeenRead = entry === null && indexOf(keeper).dropped;
  const next: Entry = { read, before: entry === null ? null : entry.read };
  try {
    keeper.setItem(key, JSON.stringify(next));
    keep(keeper, key);
  } catch {
    // A full or refused store keeps nothing, so "first time" is not known to be true; but an older copy that IS there still compares.
    return entry === null ? NONE : { kind: 'newer', before: entry.read };
  }
  if (entry === null) return mayHaveBeenRead ? NONE : { kind: 'first' };
  return { kind: 'newer', before: entry.read };
};

/** The end of this very text was in sight here. A device that keeps nothing, or holds another text by now, is asked to read it again next time. */
export const noteEnd = (keeper: ReadKeeper | null, daemon: string | undefined, task: string, read: SpecRead): void => {
  if (keeper === null || daemon === undefined || daemon === '') return;
  const key = keyOf(daemon, task);
  try {
    const entry = entryOf(keeper.getItem(key));
    if (entry?.read.version !== read.version || entry.read.markdown !== read.markdown) return;
    keeper.setItem(key, JSON.stringify({ ...entry, end: true }));
  } catch {
    // Not kept: the next visit asks for the end once more.
  }
};
