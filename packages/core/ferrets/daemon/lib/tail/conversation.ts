/**
 * The unified conversation's rules (FT-7a): what the runtime does to a translator's output before the Tail log sees it.
 *
 * - **Masking, once.** Every record text, approval summary and partial text passes the masker here and nowhere later
 *   (T4). A partial also holds back its last `L − 1` characters (`L` = the longest secret the masker knows), so a secret
 *   still being written is never shown by its first characters.
 * - **One row per record id** (T2). The same thing seen by a second source (protocol first, transcript later) adds where
 *   it was seen and adds no row. The memory of seen ids is bounded; past it the log's own unique `(ferret, record_id)`
 *   refuses a repeat.
 * - **A gap is a record** (`gap:<reason>`), so a hole in the conversation is shown, never silent.
 */
import type { RecordSourceKind, RegisterOp, TailGap, UnifiedRecord } from '../../../contract/index.ts';

/** The redaction, as the tail needs it. `longest` is the length of the longest secret `mask` can hide. */
export interface Masker {
  readonly longest: number;
  mask(text: string): string;
}

export const maskRecord = (masker: Masker, record: UnifiedRecord): UnifiedRecord => ({
  ...record,
  text: record.text === undefined ? undefined : masker.mask(record.text),
});

/** The masked text with the last `L − 1` characters held back. */
export const holdBack = (masker: Masker, text: string): string => {
  const masked = masker.mask(text);
  return masked.slice(0, Math.max(0, masked.length - (masker.longest - 1)));
};

export function maskOps(masker: Masker, ops: readonly RegisterOp[]): RegisterOp[] {
  return ops.map(op => {
    if (op.register === 'approvals' && op.upsert !== undefined)
      return { ...op, upsert: { ...op.upsert, summary: masker.mask(op.upsert.summary) } };
    if (op.register === 'partial' && op.value !== null)
      return { ...op, value: { ...op.value, text: holdBack(masker, op.value.text) } };
    return op;
  });
}

/** A marker for records known to be missing. Stable for one place in the source (`cursor`), so a re-read adds no second marker. */
export const gapRecord = (gap: TailGap, cursor: string): UnifiedRecord => ({
  recordId: `gap:${gap.reason}:${cursor}`,
  kind: 'turn',
  text: gap.filledBy === undefined ? `gap:${gap.reason}` : `gap:${gap.reason}:${gap.filledBy}`,
});

export interface Classified {
  /** Records with no row yet, each carrying every source that has shown it. */
  readonly fresh: readonly UnifiedRecord[];
  /** Ids already stored that this sighting adds provenance to. They get no row. */
  readonly merged: readonly string[];
}

export interface Conversation {
  /** Sorts records by whether they need a row. Changes nothing. */
  classify(records: readonly UnifiedRecord[], via: RecordSourceKind): Classified;
  /** Remembers every record of one sighting the log has accepted, new ones and ones it already held (their sources add up). */
  commit(records: readonly UnifiedRecord[], via: RecordSourceKind): void;
  /** Every source that has shown `recordId`, or undefined when it is not remembered. */
  sightings(recordId: string): readonly RecordSourceKind[] | undefined;
}

const union = (...lists: (readonly RecordSourceKind[] | undefined)[]): RecordSourceKind[] => [
  ...new Set(lists.flatMap(list => list ?? [])),
];

export function createConversation(remember = 4096): Conversation {
  // A Map keeps insertion order: re-setting an id moves it to the newest end, and the first key is the oldest.
  const known = new Map<string, readonly RecordSourceKind[]>();

  return {
    classify: (records, via) => {
      const fresh = new Map<string, UnifiedRecord>();
      const merged = new Set<string>();
      for (const record of records) {
        const stored = known.get(record.recordId);
        if (stored !== undefined) {
          if (!stored.includes(via)) merged.add(record.recordId);
          continue;
        }
        const held = fresh.get(record.recordId);
        fresh.set(record.recordId, {
          ...(held ?? record),
          seenVia: union(held?.seenVia ?? record.seenVia, [via]),
        });
      }
      return { fresh: [...fresh.values()], merged: [...merged] };
    },
    commit: (records, via) => {
      for (const record of records) {
        const seen = union(known.get(record.recordId), record.seenVia, [via]);
        known.delete(record.recordId);
        known.set(record.recordId, seen);
      }
      for (const oldest of known.keys()) {
        if (known.size <= remember) break;
        known.delete(oldest);
      }
    },
    sightings: recordId => known.get(recordId),
  };
}
