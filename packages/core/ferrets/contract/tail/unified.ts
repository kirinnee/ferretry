import type { Instant } from '@ferretry/std';
import type { TailRecordKind, TailTool } from './feed.ts';
import type { RecordFields } from './record-fields.ts';

/**
 * The Unified Conversation (CORE-31, widened by FT-0): one record shape no matter which harness wrote the transcript.
 * A Translator (translator.ts) produces these from a harness's own input; the Tail log stamps each with a
 * `TailVersion` and so makes it a `TailRecord`. TYPES ONLY here.
 */

/** Which kind of input a record was read from. The same words as `SourceInput['source']` (translator.ts). */
export type RecordSourceKind = 'transcript' | 'pane' | 'protocol';

export interface UnifiedRecord extends RecordFields {
  /**
   * Stable per record: the harness's own id when it has one (a Claude uuid, a Codex item id, an ACP tool call id), else
   * derived from the source's own position (a transcript line). Never from arrival order: the same thing seen twice
   * (protocol first, transcript later) carries one id, so it is one record, never a duplicate row.
   */
  readonly recordId: string;
  readonly kind: TailRecordKind;
  /** The full text, including a tool-result body; the feed omits the body unless asked. Already masked. */
  readonly text?: string;
  readonly tool?: TailTool;
  readonly at?: Instant;
  /** The turn this record belongs to, when the harness names one. */
  readonly turnId?: string;
  /** Every kind of input that has shown this record so far; a later sighting adds to it and never adds a row. */
  readonly seenVia?: readonly RecordSourceKind[];
}

/**
 * Records known to be missing (Codex deltas after a reconnect). Never a silent gap: a translator says so, and the
 * conversation holds a marker where the records would have been.
 */
export interface TailGap {
  readonly reason: 'reconnect' | 'too-large' | 'source-rotated';
  /** The record that stands in for what is missing, when known. */
  readonly filledBy?: string;
}
