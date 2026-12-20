import { createHash } from 'node:crypto';
import type { SendEntry } from './rules.ts';
import { lastAttempt } from './rules.ts';

/** Only a fingerprint survives an unresolved typed send's display window. */
export const wordKey = (text: string): string => createHash('sha256').update(text.trim()).digest('hex');

/** Several identical sends cannot be assigned individual records until every member was seen. */
export const cohortsOf = (entries: readonly SendEntry[]): readonly (readonly SendEntry[])[] => {
  const groups = new Map<string, SendEntry[]>();
  for (const entry of entries) {
    if (entry.words === undefined) continue;
    const group = `${lastAttempt(entry)?.processId ?? 'unscoped'}:${entry.words}`;
    const members = groups.get(group) ?? [];
    members.push(entry);
    groups.set(group, members);
  }
  return [...groups.values()];
};

export const ambiguousReason = (members: number, records: number): string =>
  members === 2 && records === 1
    ? 'sent twice with the same text; one was seen'
    : `sent ${members} times with the same text; ${records} distinct records were seen`;
