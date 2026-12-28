/**
 * A MESSAGE THE HARNESS TOOK BACK AND FERRETRY SENT AGAIN IS ONE MESSAGE.
 *
 * Claude Code rewinds a prompt that is stopped before its first answer into its box, and the daemon presses it once more
 * (`reopenedRetraction`). Claude's file is append-only, so it then holds the person's words in two rows: the dropped one,
 * from which nothing goes on, and the one Claude reads. Claude shows one; so does the chat.
 *
 * The log carries no parent, so the proof is the send's own record: it was pressed again within its FIRST attempt, after the
 * dropped row was written (`attemptAt`), and its evidence says that this was a take-back ({@link provenDropped}), because the
 * daemon also writes `attemptAt` late for an Enter that did not take at once. Everything else must say the same thing: the same words and as many pictures, both
 * rows written since the send was accepted, nothing at all between them (an answer, another message, a hole in the log), and
 * no other send that could be either row. Words a person really sent twice are two sends, so both stay; without a proof nothing is hidden.
 */
import type { LedgerSendRecord } from './send-ledger.ts';
import type { TranscriptEntry } from './transcript-entries.ts';

/** Whether a row can be the message of this send (the ledger's own matching: its words, or the hand-off that names it). */
type Carries = (entry: TranscriptEntry, record: LedgerSendRecord) => boolean;

/** When a send was pressed again after its harness took it back; `undefined` for a send pressed once, or one retried as a new attempt. */
const pressedAgain = (record: LedgerSendRecord): number | undefined => {
  if ((record.attempt ?? 1) !== 1 || record.fate === 'cancelled' || record.fate === 'timed_out') return undefined;
  const accepted = Date.parse(record.acceptedAt);
  const pressed = Date.parse(record.attemptAt ?? '');
  return pressed > accepted ? pressed : undefined;
};

/**
 * Whether the send's own evidence says this row is not its message any more. OPEN with evidence is a repaired take-back and
 * nothing else. Once SETTLED, the evidence of a take-back names the new row; without one it names the earliest, so nothing
 * is older than it. No evidence, or none with a time, proves nothing.
 */
const provenDropped = (record: LedgerSendRecord, writtenAt: number): boolean => {
  if (record.fate === 'accepted' || record.fate === 'queued') return record.evidence !== undefined;
  return Date.parse(record.evidence?.observedAt ?? '') > writtenAt;
};

const pictures = (entry: TranscriptEntry): number => entry.images?.length ?? 0;

/** The rows without the dropped copies. The row that stays also answers for their record ids, so a search hit still finds it. */
export const withoutTakenBackRows = (
  entries: readonly TranscriptEntry[],
  records: readonly LedgerSendRecord[],
  carries: Carries,
): readonly TranscriptEntry[] => {
  const dropped = new Set<number>();
  const stays = new Map<number, TranscriptEntry>();
  for (const record of records) {
    const pressed = pressedAgain(record);
    if (pressed === undefined) continue;
    const accepted = Date.parse(record.acceptedAt);
    const rows = entries.flatMap((entry, index) =>
      entry.kind === 'user' && entry.at !== undefined && entry.at >= accepted && carries(entry, record) ? [index] : [],
    );
    for (const [place, index] of rows.entries()) {
      const next = rows[place + 1];
      const entry = entries[index];
      if (next !== index + 1 || entry?.at === undefined || entry.at >= pressed) continue;
      if (!provenDropped(record, entry.at)) continue;
      const later = stays.get(next) ?? entries[next];
      if (later === undefined || pictures(later) !== pictures(entry)) continue;
      if (records.some(other => other !== record && (carries(entry, other) || carries(later, other)))) continue;
      dropped.add(index);
      stays.set(next, {
        ...later,
        records: [...((stays.get(index) ?? entry).records ?? [entry.id]), ...(later.records ?? [later.id])],
      });
    }
  }
  return dropped.size === 0
    ? entries
    : entries.flatMap((entry, index) => (dropped.has(index) ? [] : [stays.get(index) ?? entry]));
};
