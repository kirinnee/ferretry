/**
 * The journal's `history` event is a diff: how many leading messages the new view shares with the old, and the tail that is new.
 * Pure. Messages are immutable once made, so a shared message is usually the same object (checked first, free); a mode that hands
 * back copies is compared structurally. The cost is CPU only: what reaches the disk is the tail.
 */
import type { EventBody } from './events.ts';
import type { ModelMessage } from '../../contract/index.ts';

type Compaction = Extract<EventBody, { kind: 'history' }>['compaction'];

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const other = b as readonly unknown[];
    return a.length === other.length && a.every((item, index) => sameValue(item, other[index]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left).filter(key => left[key] !== undefined);
  const otherKeys = Object.keys(right).filter(key => right[key] !== undefined);
  return keys.length === otherKeys.length && keys.every(key => sameValue(left[key], right[key]));
}

/** The length of the common prefix of two histories. */
function commonPrefix(current: readonly ModelMessage[], next: readonly ModelMessage[]): number {
  const limit = Math.min(current.length, next.length);
  let keep = 0;
  while (keep < limit && sameValue(current[keep], next[keep])) keep += 1;
  return keep;
}

/** The `history` event that turns `current` into `next`, or undefined when nothing changed (and no compaction is to be told). */
export function historyBody(
  current: readonly ModelMessage[],
  next: readonly ModelMessage[],
  compaction: Compaction | undefined,
): EventBody | undefined {
  const keep = commonPrefix(current, next);
  if (keep === current.length && keep === next.length && compaction === undefined) return undefined;
  return {
    kind: 'history',
    keep,
    append: structuredClone(next.slice(keep)) as never,
    ...(compaction === undefined ? {} : { compaction }),
  };
}
