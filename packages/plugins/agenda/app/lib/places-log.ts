/**
 * THE LOG, a VIEW (docs/agenda.md "The four places"): closed agendas, archived topics and the audit log, merged newest first.
 * Nothing is stored twice and nothing is pushed: each source is read where it lives, one page at a time, and this file only
 * decides what is shown and in what order.
 *
 * Order is the hard part of a merge of pages. A source that has more behind its page has only shown its newest rows, so a row of
 * another source that is OLDER than that page's last row might be older than rows not yet read: it is held back until the
 * source's next page has been read ({@link mergeLog}'s watermark), so a page never shows entries out of order.
 */

import { z } from 'zod';
import type { AskRow } from '../../contract/index.ts';
import { boardOf } from './ask-answer.ts';
import { closedWord } from './closed-words.ts';

type LogKind = 'closed' | 'archived' | 'audit' | 'task';

export interface LogEntry {
  /** Unique across sources. */
  readonly key: string;
  readonly kind: LogKind;
  /** When it happened (ISO). */
  readonly at: string;
  readonly title: string;
  /** The second line: how it ended, or who did it. */
  readonly detail?: string;
  /** The ask to open, for a closed agenda or an archived topic; an audit record opens nothing. */
  readonly open?: { readonly ask: string; readonly ferret: string };
  /** The task to open, for a line of task history. */
  readonly card?: string;
}

/** One source as read so far: its entries and whether more wait behind them. */
export interface LogSource {
  readonly entries: readonly LogEntry[];
  readonly more: boolean;
}

export const closedEntry = (row: AskRow): LogEntry => ({
  key: `ask:${row.id}`,
  kind: 'closed',
  at: row.at,
  title: row.title,
  // A row has no close reason (only the whole item does): without an answer it reads plain "Closed", true in every case.
  detail: row.state === 'answered' ? closedWord(row) : 'Closed',
  open: { ask: row.id, ferret: boardOf(row) },
});

export const archivedEntry = (row: AskRow): LogEntry => ({
  key: `topic:${row.id}`,
  kind: 'archived',
  at: row.at,
  title: row.title,
  detail: 'Topic archived',
  open: { ask: row.id, ferret: boardOf(row) },
});

/** The few fields of a Gate security-log record the Log shows (Gate owns the record; this reads a page of them leniently, as the Log is a view). */
const AuditRecordSchema = z.object({ at: z.string(), event: z.string(), outcome: z.string() });
type AuditRecord = z.infer<typeof AuditRecordSchema>;

/** A page of the security log: its records, newest first. */
export const AuditPageSchema = z.object({ records: z.array(AuditRecordSchema) });

/** An audit record as one line: its event name in words, and the outcome when it did not succeed. */
export const auditEntry = (record: AuditRecord, index: number): LogEntry => ({
  key: `audit:${record.at}:${record.event}:${index}`,
  kind: 'audit',
  at: record.at,
  title: record.event.replace(/[.:-]+/gu, ' '),
  ...(record.outcome === 'succeeded' ? {} : { detail: record.outcome === 'refused' ? 'Refused' : 'Failed' }),
});

const at = (entry: LogEntry): number => Date.parse(entry.at);

/**
 * The entries of every source, newest first, minus those a source with more behind it could still be hiding something newer
 * than. The held-back entries come back once that source's next page is read.
 */
export const mergeLog = (sources: readonly LogSource[]): readonly LogEntry[] => {
  const marks = sources.flatMap(source =>
    source.more && source.entries.length > 0 ? [Math.min(...source.entries.map(at))] : [],
  );
  const watermark = marks.length === 0 ? Number.NEGATIVE_INFINITY : Math.max(...marks);
  return sources
    .flatMap(source => source.entries)
    .filter(entry => at(entry) >= watermark)
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => at(b.entry) - at(a.entry) || a.index - b.index)
    .map(({ entry }) => entry);
};

/** Whether anything is still held back or unread: the page offers "Show more" while this is true. */
export const logHasMore = (sources: readonly LogSource[]): boolean => sources.some(source => source.more);
