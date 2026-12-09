import type { Instant } from '@ferretry/std';
import type { TailRecordKind, TailTool } from './feed.ts';

/**
 * The Unified Conversation (CORE-31): one record shape no matter which harness wrote the transcript. A Translator
 * (translator.ts) produces these from a harness's own bytes; the Tail log stamps each with a `TailVersion` and so makes
 * it a `TailRecord`. TYPES ONLY here.
 */
export interface UnifiedRecord {
  /** Stable per record: derived from the source's own position (a transcript line), never from arrival order. */
  readonly recordId: string;
  readonly kind: TailRecordKind;
  /** The full text, including a tool-result body; the feed omits the body unless asked. */
  readonly text?: string;
  readonly tool?: TailTool;
  readonly at?: Instant;
}
