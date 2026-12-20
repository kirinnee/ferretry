import type { LedgerRecord } from '../../../contract/index.ts';
import { lastAttempt, type SendEntry } from './rules.ts';
import { trackerRows } from './tracker-view.ts';

/** A later untouched Mailbox row cannot acquire a physical retry while an older Tail hand still owns the line. */
export function orderedTrackerRows(
  rows: readonly LedgerRecord[],
  entries: readonly SendEntry[],
): readonly LedgerRecord[] {
  const attempts = new Map(entries.map(entry => [entry.sendId, lastAttempt(entry)]));
  let blocked = false;
  return trackerRows(rows).map((view, at) => {
    const row = rows[at]!;
    if (row.fate !== 'accepted' && row.fate !== 'queued') return view;
    if (row.owner === 'tail') {
      const phase = attempts.get(row.sendId)?.phase;
      if (phase === undefined || phase === 'prepared' || phase === 'handed') blocked = true;
    } else if (blocked && row.untyped === true && row.passive !== true) return { ...view, passive: true };
    return view;
  });
}
