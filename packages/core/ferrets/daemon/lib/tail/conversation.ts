/**
 * The unified conversation's rules (FT-7a): what the runtime does to a translator's output before the Tail log sees it.
 *
 * - **Masking, once.** Every record text, approval summary and partial text passes the masker here and nowhere later
 *   (T4). A partial also holds back its last `L − 1` characters (`L` = the longest secret the masker knows), so a secret
 *   still being written is never shown by its first characters.
 * - **One row per record id** (T2). The same thing seen by a second source (protocol first, transcript later) adds where
 *   it was seen and adds no row. The memory of seen ids is bounded; past it the log's own unique `(ferret, record_id)`
 *   refuses a repeat.
 * - **A gap is a record** (`gap:<reason>:<source-anchor>`), so a hole in the conversation is shown, never silent.
 */
import { createHmac } from 'node:crypto';
import { requestDigest } from '@ferretry/kernel/worker-db';
import type { RecordApp, RecordSourceKind, RegisterOp, TailGap, UnifiedRecord } from '../../../contract/index.ts';

/** The redaction, as the tail needs it. `longest` is the length of the longest secret `mask` can hide. */
export interface Masker {
  readonly longest: number;
  mask(text: string): string;
  /** Masks the full original once, emitting only matches/text wholly before this original-text cutoff.
   * A match crossing the cutoff is held whole. Without position-aware masking the partial is held whole. */
  maskPartial?(text: string, visibleThrough: number): string;
  /**
   * A masker that must ASK ELSEWHERE (the Tail host asks the daemon, which holds the secrets) is told every text one ingest
   * will mask before it masks any, and answers the sync `mask` from what it was told. `false`: it could not, and the ingest
   * logs nothing and keeps its place. A text it was not told is never returned as it came (fail closed). Absent: `mask` is local.
   */
  prepare?(texts: readonly string[]): Promise<boolean>;
  /**
   * The ingest is over (stored, failed or abandoned): what was asked for it is let go, so a quiet ferret holds no text of its last batch.
   */
  done?(): void;
  /**
   * The length of the ORIGINAL text when what `mask` returns for it is only the safe part of a prefix of it (the text was too large
   * to mask whole); `undefined` when it was masked whole. The record is then stored marked as shortened.
   */
  cutLength?(text: string): number | undefined;
  /** Whether masks are available right now; `false` means no stored text may be shown (absent: always). */
  ready?(): boolean;
  /** Tells `listener` when `ready` becomes true. */
  onReady?(listener: () => void): () => void;
  /** The masker for one ferret's text (its own secrets apply). Absent: this masker serves every ferret. */
  forFerret?(ferret: string): Masker;
  releaseFerret?(ferret: string): void;
}

/** An app reference with every string in it masked (its numbers and flags carry no words). */
const maskApp = (masker: Masker, app: RecordApp): RecordApp => ({
  ...app,
  server: masker.mask(app.server),
  tool: masker.mask(app.tool),
  resourceUri: masker.mask(app.resourceUri),
  ...(app.serverDigest === undefined ? {} : { serverDigest: masker.mask(app.serverDigest) }),
  ...(app.csp === undefined
    ? {}
    : {
        csp: {
          ...(app.csp.connectDomains === undefined
            ? {}
            : { connectDomains: app.csp.connectDomains.map(domain => masker.mask(domain)) }),
          ...(app.csp.resourceDomains === undefined
            ? {}
            : { resourceDomains: app.csp.resourceDomains.map(domain => masker.mask(domain)) }),
        },
      }),
});

/**
 * The one id a tool call has in the log, from its ORIGINAL id: a keyed digest (HMAC-SHA-256) under the ferret's own random salt
 * (kept in its checkpoint). It is the same on the call, the result and the app whichever harness wrote them and whatever the
 * masker knew at the time, so the pairing holds; it holds nothing of the raw id to guess; and two raw ids that the masker would
 * show as the same words stay two ids.
 */
export const correlationOf =
  (salt: string) =>
  (id: string): string =>
    createHmac('sha256', salt).update(id, 'utf8').digest('hex').slice(0, 32);

export const maskRecord = (
  masker: Masker,
  record: UnifiedRecord,
  correlate: (rawToolId: string) => string,
): UnifiedRecord => ({
  ...record,
  text: record.text === undefined ? undefined : masker.mask(record.text),
  ...(record.tool === undefined
    ? {}
    : { tool: { name: masker.mask(record.tool.name), id: correlate(record.tool.id) } }),
  // Every word of an app's reference is masked like text; the other fields (a place, media types, a flag) hold no words.
  ...(record.app === undefined ? {} : { app: maskApp(masker, record.app) }),
});

/** The last L − 1 ORIGINAL characters stay private, even when a replacement expands. */
export const holdBack = (masker: Masker, text: string): string =>
  masker.maskPartial?.(text, Math.max(0, text.length - Math.max(0, masker.longest - 1))) ?? '';

export function maskOps(masker: Masker, ops: readonly RegisterOp[]): RegisterOp[] {
  return ops.map(op => {
    if (op.register === 'approvals' && op.upsert !== undefined)
      return { ...op, upsert: { ...op.upsert, summary: masker.mask(op.upsert.summary) } };
    if (op.register === 'partial' && op.value !== null)
      return { ...op, value: { ...op.value, text: holdBack(masker, op.value.text) } };
    return op;
  });
}

/** A marker for records known to be missing. Stable for one place in the source and gap index, so a re-read adds no second marker. */
export const gapRecord = (gap: TailGap, anchor: string, index = 0): UnifiedRecord => ({
  recordId: `gap:${gap.reason}:${requestDigest([anchor, index])}`,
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
