import type { Instant } from '@ferretry/std';
import type { RegisterOp } from './registers.ts';
import type { SendProof } from './send.ts';
import type { TailGap, UnifiedRecord } from './unified.ts';

/**
 * The Translator port (FT-0 replaces CORE-0's bytes-only version): one per harness, turning that harness's own input
 * into {@link UnifiedRecord}s, register changes and send proofs. Core never names a harness: a protocol's own events
 * are the plugin's type `E`. TYPES ONLY here.
 */

/**
 * Where a translator stopped, opaque to everyone but that translator. It must survive a restart (persist as JSON).
 * A cursor must be a position, never carry harness text; an unfinished secret prefix inside an opaque cursor cannot
 * be detected. FT-8/FT-9 must keep their cursors position-only.
 */
export type TranslatorCursor = string;

/** One piece of input. */
export type SourceInput<E> =
  | {
      readonly source: 'transcript';
      /** The next whole lines of the file, starting at byte `from`; a partial last line is left unconsumed. */
      readonly bytes: Uint8Array;
      readonly from: number;
      readonly file: string;
      /** Short opaque generation from the same opened file as `bytes`; absent when not provable. */
      readonly identity?: string;
      /** A bounded omission reported by the tap. No raw line is handed to the translator for these inputs. */
      readonly lost?:
        | { readonly why: 'line-too-large'; readonly bytes: number }
        | { readonly why: 'source-unreadable' };
    }
  | {
      readonly source: 'pane';
      /** The screen text, already masked. */
      readonly look: string;
      readonly at: Instant;
    }
  | {
      readonly source: 'protocol';
      /** Already zod-parsed by the plugin; unknown fields tolerated. */
      readonly events: readonly E[];
      /**
       * The source cannot be read (a database that is not one, or lacks the tables the plugin names): the runtime writes ONE gap row
       * and keeps the cursor, so the next input that reads goes on from there. Said once per incident, never for a busy file.
       */
      readonly lost?: { readonly why: 'source-unreadable' };
      /**
       * What the tap that reads this source keeps between its looks (a database's scan positions): saved in the same checkpoint as
       * the translator's cursor and handed back by `runtime.reader('protocol')`, but never given to the translator. Absent keeps the
       * one already saved. Ids and times only: it is checked against the masks like a cursor.
       */
      readonly reader?: string;
      /**
       * Which incident of this source a `lost` marker reports: the tap raises it for every new incident and the gap row's id carries
       * it, so a second incident is a second row and not the first one's id again (a log keeps the first content of an id).
       */
      readonly incident?: number;
      /**
       * The run the incident number belongs to (0 when absent): a tap whose numbers ran out starts the next run at 1, and the gap
       * row's id carries both. The runtime refuses a (run, incident) that is not strictly above the highest it took for this source.
       */
      readonly epoch?: number;
      /**
       * This input's progress must be in the log's checkpoint before the ingest answers, even when it has no row to carry it (an
       * incident that ends with an empty read: a restart before the coalesced save would bring the old marker back). The ingest
       * fails when the checkpoint is refused, so the tap reads again.
       */
      readonly durable?: true;
    };

export interface TranslatorInput<E> {
  readonly input: SourceInput<E>;
  readonly cursor?: TranslatorCursor;
}

export interface TranslatorOutput {
  readonly records: readonly UnifiedRecord[];
  readonly registers: readonly RegisterOp[];
  readonly proofs: readonly SendProof[];
  readonly gaps: readonly TailGap[];
  readonly cursor: TranslatorCursor;
  /** transcript: bytes consumed; protocol: events consumed; pane: 0 or 1. */
  readonly consumed: number;
}

/** Pure and incremental: same input and cursor → same output. No I/O, no clock. */
export interface Translator<E = never> {
  /** The harness this translates (`claude-code`, `codex`, …), as its plugin names it. */
  readonly harness: string;
  /** Only a trusted translator's code may declare that its producer already keyed tool ids before masking. Never a record field. */
  readonly toolIds?: 'opaque';
  translate(input: TranslatorInput<E>): TranslatorOutput;
}

/**
 * The most a translator's cursor may weigh, as the string it returns (UTF-16 units): the runtime refuses a longer one, and a refused
 * ingest never advances, so a translator keeps its OWN cursor within this (dropping detail, never position) instead of leaving the
 * refusal to a later poll. The one owner of the number: the runtime's checks and every translator read it from here.
 */
export const TRANSLATOR_CURSOR_MAX = 16 * 1024;
