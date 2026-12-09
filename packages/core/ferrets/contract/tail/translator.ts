import type { UnifiedRecord } from './unified.ts';

/**
 * The Translator port: one per harness, turning that harness's own bytes into {@link UnifiedRecord}s (CORE-32, 33,
 * and the built-in harness's own). It is incremental: bytes read = bytes appended, never the whole file again.
 * TYPES ONLY here.
 */

/** Where a translator stopped, opaque to everyone but that translator. It must survive a restart (persist as JSON). */
export type TranslatorCursor = string;

export interface TranslatorInput {
  /** The next bytes of the source after `cursor`; a partial last line is left unconsumed. */
  readonly bytes: Uint8Array;
  readonly cursor?: TranslatorCursor;
  /** Which stream the bytes came from: the harness's transcript, or the pane (where a harness has no transcript). */
  readonly source: 'transcript' | 'pane';
}

export interface TranslatorOutput {
  readonly records: readonly UnifiedRecord[];
  readonly cursor: TranslatorCursor;
  /** How many of `bytes` were consumed; the rest are offered again with the next read. */
  readonly consumed: number;
}

export interface Translator {
  /** The harness this translates (`claude-code`, `codex`, …), as its plugin names it. */
  readonly harness: string;
  translate(input: TranslatorInput): TranslatorOutput;
}
