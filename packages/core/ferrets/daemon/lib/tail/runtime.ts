/**
 * One tail's translator, conversation and independent effect lanes. Rows carry only prior progress, then a checkpoint
 * atomically saves source-specific progress, staged registers and provenance. An append carries only the previous
 * transcript checkpoint: a crash or failed batch can replay rows by id, but never skip an earlier failure.
 */
import { randomBytes } from 'node:crypto';
import type { Cancel, Clock } from '@ferretry/kernel/contract';
import { type DbFailure, requestDigest } from '@ferretry/kernel/worker-db';
import { type Result, epochMs, err, instantFromEpochMs, milliseconds, ok } from '@ferretry/std';
import { z } from 'zod';
import type {
  AttemptSettled,
  DeliverRequest,
  FerretId,
  HarnessChannel,
  RegisterName,
  RegisterSnapshot,
  SendPort,
  SendProof,
  TailVersion,
  Translator,
  TranslatorCursor,
  TranslatorInput,
  TranslatorOutput,
  UnifiedRecord,
} from '../../../contract/index.ts';
import {
  RECORD_IDENTITY,
  type RecordApp,
  RecordSentSchema,
  RecordSourceSchema,
  TRANSLATOR_CURSOR_MAX,
  recordFieldsOf,
} from '../../../contract/index.ts';
import type { TailAppendResult, TailAppended, TailEntry, TailLogWriter } from '../tail-log/writer.ts';
import { MAX_BODY_BYTES, bodyBytes } from '../tail-log/schema.ts';
import { SAVED_STATE_MAX } from '../tail-rows/read.ts';
import { type Masker, correlationOf, createConversation, gapRecord, maskOps, maskRecord } from './conversation.ts';
import { type LaneFailure, type LaneLimits, type LaneName, LANE_LIMITS, createLanes } from './lanes.ts';
import { DIGEST_PATTERN, type LineProof, PROOF_BYTES, lineProof } from './line-proof.ts';
import { wellFormedId, wellFormedOutput } from './record-id.ts';
import { createRegisterTable, savedRegisters } from './registers.ts';

export const BODY_KEEP_OVER = 64 * 1024;
const KEEP_EDGE = 4 * 1024;
const SOURCE_UNREADABLE_TEXT = 'the end of the earlier transcript could not be read';
const offsetSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const cursorSchema = z.string().max(TRANSLATOR_CURSOR_MAX);
const checkpointSchema = z.object({
  version: z.literal(1),
  /** This ferret's own random salt for its tool call ids ({@link correlationOf}): no secret, and never a raw id. */
  salt: z
    .string()
    .regex(/^[0-9a-f]{32}$/u)
    .optional(),
  selection: offsetSchema.optional(),
  transcriptOffset: offsetSchema,
  sources: z.record(
    z.string().regex(/^(protocol|pane|transcript:[a-f0-9]{64})$/),
    z.object({
      offset: offsetSchema,
      cursor: cursorSchema,
      identity: z.string().max(128).optional(),
      reader: z.string().max(SAVED_STATE_MAX).optional(),
      file: z.string().max(4096).optional(),
      /** Who read this file ({@link TailRuntimeDeps.reads}): a restart drains its rest with that translator, no other. */
      reads: z.string().max(160).optional(),
      discarding: z.boolean().optional(),
      /** The last complete line before `offset`, saved in the same record: what a later read (after a switch or a restart) finds again before it trusts that offset. */
      proof: z
        .object({ length: z.number().int().positive().max(PROOF_BYTES), digest: z.string().regex(DIGEST_PATTERN) })
        .optional(),
    }),
  ),
});
type Checkpoint = z.infer<typeof checkpointSchema>;

/**
 * Transcript entries the checkpoint keeps, newest first kept. One entry is made per transcript FILE, so without a cap a
 * ferret that rolls files for long enough grows its envelope past the 64 KiB the safety check allows, and every ingest
 * fails `checkpoint is unsafe` for ever. An older file's cursor is only ever used as "the previous file" on a rotation.
 */
export const MAX_TRANSCRIPT_SOURCES = 16;
/** A checkpoint of an ingest that stored no row waits this long for company (Codex deltas arrive many times a second). */
export const CHECKPOINT_COALESCE_MS = 250;

const isTranscriptKey = (key: string): boolean => key.startsWith('transcript:');
const transcriptKey = (file: string): string => `transcript:${requestDigest(file)}`;

/**
 * What the saved envelope may weigh, serialized. The safety check refuses an envelope past 64 KiB, and one cursor may be 16 KiB,
 * so a COUNT of entries does not bound it (five 14 KiB cursors pass the count and fail the check, for ever). Older transcript
 * entries are dropped, oldest first, until the envelope fits; the file being read is never one of them.
 */
export const ENVELOPE_BUDGET_BYTES = 60 * 1024;
/** What the safety check lets a saved envelope weigh, in UTF-8 bytes: the unit the log stores it in (not UTF-16 units). */
const ENVELOPE_LIMIT_BYTES = 64 * 1024;
const utf8 = new TextEncoder();
const byteLength = (text: string): number => utf8.encode(text).length;

/** `key` moves to the newest end, and only the newest {@link MAX_TRANSCRIPT_SOURCES} transcript entries stay. */
function withSource(
  sources: Checkpoint['sources'],
  key: string,
  value: Checkpoint['sources'][string],
): Checkpoint['sources'] {
  // A pane or protocol source keeps its place (only the order of transcript files means anything), so a look never reorders the saved envelope.
  const placed = !isTranscriptKey(key) && key in sources;
  const moved: [string, Checkpoint['sources'][string]][] = placed
    ? Object.entries({ ...sources, [key]: value })
    : [...Object.entries(sources).filter(([held]) => held !== key), [key, value]];
  const kept = new Set(
    moved
      .map(([held]) => held)
      .filter(isTranscriptKey)
      .slice(-MAX_TRANSCRIPT_SOURCES),
  );
  return Object.fromEntries(moved.filter(([held]) => !isTranscriptKey(held) || kept.has(held)));
}

/** The envelope as text, without the pane's count of looks: a look that moves only that count has nothing worth a write. */
const withoutLookCount = (envelope: Checkpoint): string =>
  JSON.stringify({
    ...envelope,
    sources: Object.fromEntries(
      Object.entries(envelope.sources).map(([key, entry]) => [key, key === 'pane' ? { ...entry, offset: 0 } : entry]),
    ),
  });

/** The envelope with the oldest transcript entries (never `keep`) dropped until it weighs no more than the budget. */
function withinBudget(envelope: Checkpoint, keep: string): Checkpoint {
  const entries = Object.entries(envelope.sources);
  const weight = (): number => byteLength(JSON.stringify({ ...envelope, sources: Object.fromEntries(entries) }));
  while (weight() > ENVELOPE_BUDGET_BYTES) {
    const oldest = entries.findIndex(([held]) => isTranscriptKey(held) && held !== keep);
    // Only what cannot be dropped is left (the protocol and pane entries, the file being read): the safety check then refuses it.
    if (oldest < 0) break;
    entries.splice(oldest, 1);
  }
  return { ...envelope, sources: Object.fromEntries(entries) };
}

export interface TailRuntimeDeps<E> {
  readonly ferret: FerretId;
  readonly boot: string;
  readonly translator: Translator<E>;
  /** Names the translator (`harness:x` or `format:y`): saved with every file read with it. */
  readonly reads?: string;
  readonly masker: Masker;
  readonly log: Pick<TailLogWriter, 'append' | 'checkpoint' | 'head'>;
  readonly channel: Pick<HarnessChannel, 'deliver'>;
  readonly clock: Pick<Clock, 'after' | 'nowMs'>;
  /** Transcript-byte resume point from the newest row; the checkpoint envelope includes every source's position. */
  readonly resumeAt?: number;
  /**
   * The newest version of this ferret's log when the runtime starts (the log's head, which only goes up): the anchor of an incident's gap
   * row. Absent for a ferret with no row yet.
   */
  readonly head?: TailVersion;
  /** Saved versioned source checkpoint envelope. Translator cursors belong to their individual source entries. */
  readonly cursor?: TranslatorCursor;
  readonly restored?: RegisterSnapshot;
  readonly limits?: LaneLimits;
  readonly remember?: number;
  /** How long progress that stored no row waits for company before it is saved; 0 saves it with every input. Default {@link CHECKPOINT_COALESCE_MS}. */
  readonly checkpointEveryMs?: number;
  /** A new salt for a ferret whose checkpoint names none (tests make it fixed). */
  readonly mintSalt?: () => string;
}

export type IngestFailure =
  | LaneFailure
  | { readonly kind: 'translator'; readonly message: string }
  /** The masker could not mask this input (the daemon did not answer): nothing was logged and the place is kept. */
  | { readonly kind: 'masks-unavailable' }
  | { readonly kind: 'log'; readonly failure: DbFailure };
export interface Ingested {
  readonly stored: number;
  readonly duplicates: number;
  readonly merged: number;
  readonly gaps: number;
  readonly proofs: number;
  readonly changed: readonly RegisterName[];
  readonly cursor: TranslatorCursor;
  /** Progress in this input's source units. */
  readonly offset: number;
}
export type EffectLane = Exclude<LaneName, 'translate' | 'send'>;
export interface TailRuntime<E> extends SendPort {
  ingest(input: TranslatorInput<E>): Promise<Result<Ingested, IngestFailure>>;
  registers(): RegisterSnapshot;
  /**
   * The byte of `file` the next read starts at: the checkpoint's own progress for THAT file, which a late-finishing ingest may
   * have moved. A file the checkpoint never read starts at 0 (and its translator is handed the previous file's cursor, so it says
   * `source-rotated`); only a checkpoint that knows no transcript file at all answers its bare offset, the log's resume point.
   */
  position(file: string, identity?: string): number;
  /**
   * The proof saved in the same record as {@link position} of `file`: the last complete line before that offset. `undefined` when
   * none was saved (an offset above 0 with no proof is NOT trusted) or the file is not the one the offset belongs to.
   */
  proof(file: string, identity?: string): LineProof | undefined;
  /** The selected transcript in the saved checkpoint, recovered before following a different desired path. */
  currentFile(): string | undefined;
  /** The translator cursor the checkpoint holds for a non-file source (`protocol`): where a rows tap reads from. */
  cursor(source: 'protocol'): string | undefined;
  /** What the tap that reads `protocol` input last saved beside the cursor (see `SourceInput.reader`): never part of the translator's cursor. */
  reader(source: 'protocol'): string | undefined;
  /** Who read that file ({@link TailRuntimeDeps.reads}), when the checkpoint says. */
  currentReads(): string | undefined;
  /** Durably selects a source even before its first bytes exist. Selecting the current source is a no-op. */
  select(file: string): Promise<Result<void, IngestFailure>>;
  /** The saved offset is inside a line over the cap: continue bounded discard until its newline. */
  skipping(file: string, identity?: string): boolean;
  /** Saves progress an ingest left waiting (see {@link CHECKPOINT_COALESCE_MS}); answers when the log has it or refused it. */
  flush(): Promise<void>;
  run<T>(lane: EffectLane, task: (signal: AbortSignal) => Promise<T>): Promise<Result<T, LaneFailure>>;
}

/**
 * Every string a cursor check masks: the cursor, each quoted token in it and, in turn, each of those decoded (escaping a
 * secret in a cursor is not redaction). `undefined`: too long, too many, or not decodable, so it is unsafe whatever the masks say.
 */
export function cursorStrings(cursor: string, maxLength = TRANSLATOR_CURSOR_MAX): string[] | undefined {
  if (!z.string().max(maxLength).safeParse(cursor).success) return undefined;
  const found: string[] = [];
  const pending = [cursor];
  while (pending.length > 0) {
    if (found.length >= 1024) return undefined;
    const text = pending.pop() as string;
    found.push(text);
    // Scan every quoted token, including overwritten keys and nested serialized cursors. Parsing an object whole
    // would lose a secret in an earlier duplicate key. Each decoded token is checked and scanned in turn.
    for (const token of text.matchAll(/"(?:[^"\\]|\\.)*"/g)) {
      try {
        pending.push(JSON.parse(token[0]) as string);
      } catch {
        return undefined;
      }
    }
  }
  return found;
}

/** Check decoded JSON strings too: escaping a secret in a cursor is not redaction. Never save a lossy masked cursor. */
function safeCursor(masker: Masker, cursor: string, maxLength = TRANSLATOR_CURSOR_MAX): boolean {
  return cursorStrings(cursor, maxLength)?.every(text => masker.mask(text) === text) ?? false;
}

const notify = <T>(listeners: ReadonlySet<(value: T) => void>, value: T): void => {
  for (const listener of listeners)
    try {
      listener(value);
    } catch {
      /* The other listeners still hear the answer. */
    }
};
const logFailure = (): Result<never, IngestFailure> =>
  err({ kind: 'log', failure: { kind: 'failed', message: 'the tail log could not store this input' } });
const timedOut = (): Result<never, IngestFailure> => err({ kind: 'timeout', lane: 'translate' });

/** What a masker that asks elsewhere is told before it masks (see {@link Masker.prepare}); a failed or absent ask is `false`. */
async function prepared(masker: Masker, texts: readonly string[]): Promise<boolean> {
  if (masker.prepare === undefined) return true;
  try {
    return await masker.prepare(texts);
  } catch {
    return false;
  }
}

/** The strings of an app reference that the masker sees (the numbers and flags carry no words). */
function appWords(app: RecordApp): string[] {
  return [
    app.server,
    app.tool,
    app.resourceUri,
    ...(app.serverDigest === undefined ? [] : [app.serverDigest]),
    ...(app.csp?.connectDomains ?? []),
    ...(app.csp?.resourceDomains ?? []),
  ];
}

/** Every text one translator output sends through the masker: record and gap texts, approval summaries, partials, cursors. */
function textsToMask(out: TranslatorOutput, next: string, unreadable = false): string[] {
  const texts: string[] = [];
  if (unreadable) texts.push(SOURCE_UNREADABLE_TEXT);
  for (const record of out.records) {
    if (record.text !== undefined) texts.push(record.text);
    if (record.tool !== undefined) texts.push(record.tool.name, record.tool.id);
    // The words an app's reference stores, and the key of each send proof, are masked too: a masker that must be told first is told them.
    const app = recordFieldsOf({ app: record.app }).app;
    if (app !== undefined) texts.push(...appWords(app));
  }
  texts.push(...out.proofs.map(proof => proof.key));
  for (const [index, gap] of out.gaps.entries()) texts.push(gapRecord(gap, '', index).text ?? '');
  for (const op of out.registers) {
    if (op.register === 'approvals' && op.upsert !== undefined) texts.push(op.upsert.summary);
    if (op.register === 'partial' && op.value !== null) texts.push(op.value.text);
  }
  texts.push(...(cursorStrings(out.cursor) ?? []), ...(cursorStrings(next, 64 * 1024) ?? []));
  return texts;
}

export function createTailRuntime<E>(deps: TailRuntimeDeps<E>): TailRuntime<E> {
  /** This reader's own entry: another translator's cursor means nothing to this one. */
  const mine = <S extends { readonly reads?: string | undefined }>(entry: S | undefined): S | undefined =>
    entry === undefined || entry.reads === undefined || entry.reads === deps.reads ? entry : undefined;
  const reading = deps.reads === undefined ? {} : { reads: deps.reads };
  const limits = deps.limits ?? LANE_LIMITS;
  const lanes = createLanes({
    clock: deps.clock,
    limits: { ...limits, translate: { ...limits.translate, running: 1 } },
  });
  // A lane deadline answers its caller before uncancellable work ends. Detach must join the actual work,
  // including queued inputs, before a replacement runtime can change the same durable source selection.
  // These joins end at the database request/batching deadlines or redaction.mask request deadline. The tap
  // joins its own bounded read (10 s) before flushing; translators are pure over the bounded input.
  const translations = new Set<Promise<void>>();
  const runTranslate = <T>(task: (signal: AbortSignal) => Promise<T>): Promise<Result<T, LaneFailure>> => {
    const settled = Promise.withResolvers<void>();
    translations.add(settled.promise);
    let started = false;
    const finish = (): void => {
      translations.delete(settled.promise);
      settled.resolve();
    };
    return lanes
      .run('translate', async signal => {
        started = true;
        try {
          return await task(signal);
        } finally {
          try {
            deps.masker.done?.();
          } finally {
            finish();
          }
        }
      })
      .finally(() => {
        if (!started) finish();
      });
  };
  const conversation = createConversation(deps.remember);
  let table = createRegisterTable(deps.boot, deps.restored);
  const settledListeners = new Set<(settled: AttemptSettled) => void>();
  const proofListeners = new Set<(proof: SendProof) => void>();
  /**
   * The log's head as this runtime last knew it: the start head, then the newest every append answered. An incident's gap row is
   * anchored on it, and storing that row moves the head up, so the next incident can never take the same id, whether the checkpoint
   * entry, the reader string or the clock was lost.
   */
  let head: TailVersion = deps.head ?? { epoch: 0, seq: 0 };
  let headUnknown = false;
  const newer = (a: TailVersion, b: TailVersion): boolean =>
    a.epoch > b.epoch || (a.epoch === b.epoch && a.seq > b.seq);
  let checkpoint: Checkpoint = { version: 1, sources: {}, transcriptOffset: deps.resumeAt ?? 0 };
  if (deps.cursor !== undefined && safeCursor(deps.masker, deps.cursor, 64 * 1024)) {
    try {
      const parsed = checkpointSchema.safeParse(JSON.parse(deps.cursor));
      if (parsed.success) checkpoint = parsed.data;
    } catch {
      // An unreadable checkpoint starts at the transcript offset supplied by the log reader.
    }
  }

  // Every tool id of this ferret is keyed by ONE salt that its checkpoint keeps; a checkpoint without one gets one now.
  const salt = checkpoint.salt ?? (deps.mintSalt ?? ((): string => randomBytes(16).toString('hex')))();
  checkpoint = { ...checkpoint, salt };
  const correlation = correlationOf(salt);
  const correlate =
    deps.translator.toolIds === 'opaque'
      ? (id: string): string => id
      : (id: string): string => correlation(wellFormedId(id));

  // Progress an input left without a row to carry it: saved once, after {@link CHECKPOINT_COALESCE_MS}, or by `flush`.
  let dirty = false;
  let flushTimer: Cancel | undefined;
  const cancelFlush = (): void => {
    flushTimer?.();
    flushTimer = undefined;
  };
  const saveProgress = async (): Promise<void> => {
    cancelFlush();
    while (translations.size > 0) await Promise.all(translations);
    cancelFlush();
    if (!dirty) return;
    dirty = false;
    const saved = await deps.log.checkpoint({
      ferret: deps.ferret,
      sourceOffset: checkpoint.transcriptOffset,
      cursors: JSON.stringify(checkpoint),
      registers: savedRegisters(table.snapshot()),
      records: [],
    });
    // A refused save stays owed: the next input, or the next flush, offers it again.
    if (!saved.ok) dirty = true;
  };
  let saving: Promise<void> | undefined;
  const flush = async (): Promise<void> => {
    // Detach also joins a timer's checkpoint save, including its bounded database deadline and retry waits. What was read while
    // that save was under way is not in it, so one more save follows: nothing is left for a timer to write after detach answers.
    await saving;
    saving ??= saveProgress().finally(() => {
      saving = undefined;
    });
    await saving;
  };
  const waiting = (): void => {
    dirty = true;
    flushTimer ??= deps.clock.after(milliseconds(deps.checkpointEveryMs ?? CHECKPOINT_COALESCE_MS), () => void flush());
  };

  /** The newest transcript entry: the file selected now. */
  const selectedSource = () =>
    Object.entries(checkpoint.sources)
      .filter(([name]) => isTranscriptKey(name))
      .at(-1)?.[1];
  const select = async (file: string, signal: AbortSignal): Promise<Result<void, IngestFailure>> => {
    const current = selectedSource();
    if (current?.file === file && mine(current) !== undefined) return ok(undefined);
    const key = transcriptKey(file);
    const held = checkpoint.sources[key];
    const selected = {
      ...(held ?? { offset: 0, cursor: '' }),
      ...(mine(held) === undefined ? { cursor: '' } : {}),
      file,
      ...reading,
    };
    const next = withinBudget(
      {
        version: 1,
        salt,
        selection: (checkpoint.selection ?? 0) + 1,
        transcriptOffset: selected.offset,
        sources: withSource(checkpoint.sources, key, selected),
      },
      key,
    );
    const serialized = JSON.stringify(next);
    if (!(await prepared(deps.masker, cursorStrings(serialized, ENVELOPE_LIMIT_BYTES) ?? [])))
      return err({ kind: 'masks-unavailable' });
    if (
      !checkpointSchema.safeParse(next).success ||
      bodyBytes(serialized) > ENVELOPE_LIMIT_BYTES ||
      !safeCursor(deps.masker, serialized, ENVELOPE_LIMIT_BYTES)
    )
      return err({ kind: 'translator', message: 'the translator checkpoint is unsafe' });
    if (signal.aborted) return timedOut();
    // An older coalesced checkpoint may already be queued, but cannot be queued AFTER this selection.
    flushTimer?.();
    flushTimer = undefined;
    const saved = await deps.log.checkpoint({
      ferret: deps.ferret,
      sourceOffset: next.transcriptOffset,
      cursors: serialized,
      registers: savedRegisters(table.snapshot()),
      records: [],
    });
    if (!saved.ok) {
      if (dirty) waiting();
      return logFailure();
    }
    checkpoint = next;
    dirty = false;
    return ok(undefined);
  };

  /**
   * The row contract's place: a transcript row keeps the byte `offset` and `length` of its line (the translator knows them), with the
   * file's `identity` beside them when it is 16 lowercase hex characters (anything else, `i:<dev:ino>` included, is no proof and is
   * left out). A row from a pane or a protocol has no file, and a place that is not whole counts is dropped: the row is still a row.
   */
  const withPlace = (record: UnifiedRecord, identity: string | undefined, fromFile: boolean): UnifiedRecord => {
    // The other fields are checked as the contract spells them (an app's csp over its cap is left off): one that does not fit is left out.
    const { source: given, by, clipped, images, failed, startedAt, app, sent: _forged, ...words } = record;
    const rest: UnifiedRecord = { ...words, ...recordFieldsOf({ by, clipped, images, failed, startedAt, app }) };
    if (!fromFile || given === undefined) return rest;
    const parsed = RecordSourceSchema.safeParse({
      via: 'transcript',
      ...(identity !== undefined && RECORD_IDENTITY.test(identity) ? { identity } : {}),
      offset: given.offset,
      length: given.length,
    });
    return parsed.success ? { ...rest, source: parsed.data } : rest;
  };
  /**
   * The send proof on the stored row: the runtime alone sets it, from the proof of the same batch for this record. The key goes through
   * the masks, and a key they CHANGE leaves the field off (a changed key must never match anything); so does one that does not fit.
   */
  const withSent = (record: UnifiedRecord, proof: SendProof | undefined): UnifiedRecord => {
    if (proof === undefined || deps.masker.mask(proof.key) !== proof.key) return record;
    const sent = RecordSentSchema.safeParse({ key: proof.key, via: proof.via });
    return sent.success ? { ...record, sent: sent.data } : record;
  };
  const shorten = (record: UnifiedRecord, cutFrom?: number): UnifiedRecord => {
    const text = record.text;
    if (text === undefined || (cutFrom === undefined && bodyBytes(JSON.stringify(record)) <= BODY_KEEP_OVER))
      return record;
    return {
      ...record,
      // A text the masker could only mask in part is already the safe part of a prefix: it is marked, and cut again only if it is long.
      text:
        bodyBytes(JSON.stringify(record)) <= BODY_KEEP_OVER
          ? text
          : `${text.slice(0, KEEP_EDGE)}\n…\n${text.slice(-KEEP_EDGE)}`,
      // The mark of a shortened text is its own: the whole length. Where the line sits is `source`, a different fact.
      clipped: cutFrom ?? text.length,
    };
  };
  const entryOf = (record: UnifiedRecord): TailEntry => ({
    ferret: deps.ferret,
    recordId: record.recordId,
    kind: record.kind,
    body: JSON.stringify(record),
    atMs: record.at === undefined ? deps.clock.nowMs() : epochMs(record.at),
    sourceOffset: checkpoint.transcriptOffset,
    // The line's own place, for a search hit or a fork to find the row by.
    ...(record.source === undefined
      ? {}
      : {
          place: {
            ...(record.source.identity === undefined ? {} : { identity: record.source.identity }),
            start: record.source.offset,
          },
        }),
  });

  const translate = async (
    input: TranslatorInput<E>,
    signal: AbortSignal,
  ): Promise<Result<Ingested, IngestFailure>> => {
    if (signal.aborted) return timedOut();
    // A write may have committed even though its reply/head read failed. Recover BEFORE choosing another gap anchor,
    // including when this retry's translator returns no rows at all.
    if (headUnknown) {
      const current = await deps.log.head(deps.ferret);
      if (!current.ok) return logFailure();
      if (current.value !== undefined && newer(current.value, head)) head = current.value;
      headUnknown = false;
    }
    const source = input.input;
    const via = source.source;
    const key = source.source === 'transcript' ? transcriptKey(source.file) : via;
    const held = checkpoint.sources[key];
    const identity =
      source.source === 'transcript'
        ? (source.identity ?? (source.lost?.why === 'source-unreadable' ? held?.identity : undefined))
        : undefined;
    // What the tap that reads a protocol source keeps beside the cursor: the new one, or the one already saved.
    const reader = source.source === 'protocol' ? (source.reader ?? held?.reader) : undefined;
    // A NEW transcript file has no cursor of its own: it is handed the previous file's, so its translator can see that
    // the file changed and say `source-rotated` (the entries keep insertion order, the newest file last).
    const previous = mine(selectedSource())?.cursor;
    const cursor = input.cursor ?? mine(held)?.cursor ?? (source.source === 'transcript' ? previous : undefined);
    if (cursor !== undefined && !(await prepared(deps.masker, cursorStrings(cursor) ?? [])))
      return err({ kind: 'masks-unavailable' });
    if (cursor !== undefined && !safeCursor(deps.masker, cursor))
      return err({ kind: 'translator', message: 'the translator cursor is unsafe' });
    let out: TranslatorOutput;
    const lost = source.source === 'pane' ? undefined : source.lost;
    if (
      source.source === 'transcript' &&
      lost?.why === 'line-too-large' &&
      (!offsetSchema.safeParse(lost.bytes).success || lost.bytes === 0 || lost.bytes !== source.bytes.length)
    )
      return err({ kind: 'translator', message: 'the skipped transcript progress is invalid' });
    try {
      out =
        lost !== undefined
          ? {
              records: [],
              registers: [],
              proofs: [],
              gaps:
                lost.why === 'source-unreadable' || held?.identity !== identity || held?.discarding !== true
                  ? [{ reason: lost.why === 'source-unreadable' ? 'source-rotated' : 'too-large' }]
                  : [],
              // Missing bytes or an unreadable source invalidate the harness's turn context. The explicit gap replaces it;
              // a fresh translator cursor avoids reporting the same omission again on the next complete line.
              cursor: source.source === 'protocol' ? (cursor ?? '') : '',
              consumed: lost.why === 'source-unreadable' ? 0 : lost.bytes,
            }
          : deps.translator.translate({ ...input, cursor });
    } catch {
      return err({ kind: 'translator', message: 'the translator could not read this input' });
    }
    // The one boundary for harness-chosen ids: from here on every id is well formed (see record-id.ts).
    out = wellFormedOutput(out);
    const start = source.source === 'transcript' ? source.from : (held?.offset ?? 0);
    const end = start + out.consumed;
    if (!offsetSchema.safeParse(end).success || !offsetSchema.safeParse(out.consumed).success)
      return err({ kind: 'translator', message: 'the translator source progress is invalid' });
    // The last line the offset now stands behind is saved WITH it. An input that took nothing keeps the proof only while it
    // leaves the offset where it was, in the same file.
    const lastLine: LineProof | undefined =
      source.source !== 'transcript'
        ? undefined
        : out.consumed > 0
          ? lineProof(source.bytes.subarray(0, out.consumed))
          : end === held?.offset && held.identity === identity
            ? held.proof
            : undefined;
    // The envelope this input would save is judged BEFORE a row is written: a refusal after the rows would leave them stored with
    // no progress to match, and every later input of this file refused the same way.
    const next: Checkpoint = withinBudget(
      {
        version: 1,
        salt,
        ...(checkpoint.selection === undefined ? {} : { selection: checkpoint.selection }),
        transcriptOffset: via === 'transcript' ? end : checkpoint.transcriptOffset,
        sources: withSource(checkpoint.sources, key, {
          offset: end,
          cursor: out.cursor,
          ...(identity === undefined ? {} : { identity }),
          ...(reader === undefined ? {} : { reader }),
          ...(source.source === 'transcript' ? { file: source.file, ...reading } : {}),
          ...(lastLine === undefined ? {} : { proof: lastLine }),
          ...(source.source === 'transcript' && lost?.why === 'line-too-large' && source.bytes.at(-1) !== 10
            ? { discarding: true }
            : {}),
        }),
      },
      key,
    );
    const serialized = JSON.stringify(next);
    // A masker that asks elsewhere is told every text this input will mask before it masks any (fail closed when it cannot).
    if (
      !(await prepared(
        deps.masker,
        textsToMask(out, serialized, source.source === 'transcript' && source.lost?.why === 'source-unreadable'),
      ))
    )
      return err({ kind: 'masks-unavailable' });
    if (signal.aborted) return timedOut();
    if (!safeCursor(deps.masker, out.cursor))
      return err({ kind: 'translator', message: 'the translator cursor is unsafe' });
    // Bytes, not units: a cursor of CJK text weighs three bytes a unit, and the budget above was met in bytes.
    if (
      !checkpointSchema.safeParse(next).success ||
      byteLength(serialized) > ENVELOPE_LIMIT_BYTES ||
      !safeCursor(deps.masker, serialized, ENVELOPE_LIMIT_BYTES)
    )
      return err({ kind: 'translator', message: 'the translator checkpoint is unsafe' });
    const finished = (): Result<Ingested, IngestFailure> => {
      // New insertions and unfinished records recovered by any batch can tell their original durable proof.
      // The checkpoint consumes their durable pending marks; no bounded recent-proof cache decides this.
      const proven = [...durableProofs.values()];
      for (const proof of proven) notify(proofListeners, proof);
      return ok({
        stored,
        duplicates,
        merged: merged.length,
        gaps: out.gaps.length + rewritten + dropped,
        proofs: proven.length,
        changed,
        cursor: out.cursor,
        offset: end,
      });
    };
    const staged = table.fork();
    // A look is dated by the instant it was taken; a file read by now: the order rule never lets a read-late line go back in time.
    const arrival = source.source === 'pane' ? source.at : instantFromEpochMs(deps.clock.nowMs());
    const changed = staged.apply(maskOps(deps.masker, out.registers), arrival);
    const anchor = JSON.stringify(
      source.source === 'transcript'
        ? [key, identity ?? null, start]
        : // An incident, and a FRESH read (the cursor `''`: a clean start on another session, which names nothing of its own), are told apart
          // by the log's head. A read that carries its own cursor keeps it: the same read again is the same gap, once.
          source.source === 'protocol' && (source.incident !== undefined || input.cursor === '')
          ? [key, 'incident', head.epoch, head.seq]
          : [key, input.cursor ?? start],
    );
    // The send proof of this batch, by the record it shows: one record has at most one proof.
    const proofOf = new Map(out.proofs.map(proof => [proof.recordId, proof]));
    const masked = [
      ...out.gaps.map((gap, index) => {
        const record = gapRecord(gap, anchor, index);
        return source.source === 'transcript' && source.lost?.why === 'source-unreadable'
          ? { ...record, text: SOURCE_UNREADABLE_TEXT }
          : record;
      }),
      ...out.records,
    ].map(record =>
      shorten(
        withSent(
          maskRecord(deps.masker, withPlace(record, identity, source.source === 'transcript'), correlate),
          proofOf.get(record.recordId),
        ),
        record.text === undefined ? undefined : deps.masker.cutLength?.(record.text),
      ),
    );
    const { fresh, merged } = conversation.classify(masked, via);
    // Include provenance and shortening metadata in the final size. Invalid non-text metadata is refused before
    // any row is offered, so the writer can never reject a later row for size after committing an earlier one.
    const entries = fresh.map(entryOf);
    if (entries.some(entry => bodyBytes(entry.body) > MAX_BODY_BYTES))
      return err({ kind: 'translator', message: 'the translator record metadata is too large' });
    let stored = 0;
    let duplicates = 0;
    // Keep batching, but fence every row of this ingest together: once one batch fails, the writer refuses its
    // later batches too. What is committed is always a prefix, and a replay fills its suffix in file order.
    const group = {};
    const written = await Promise.allSettled(entries.map(async entry => deps.log.append(entry, group)));
    // The head the log answered is taken before anything else, even when this ingest is over: a row that was stored moved it.
    // A replayed batch answers the head too (READ, never older than its rows), so an incident can never anchor on a stale one.
    const durableProofs = new Map<string, SendProof>();
    const changedRows: TailEntry[] = [];
    const accept = (answer: TailAppended, entry: TailEntry): void => {
      if (newer(answer.head, head)) head = answer.head;
      const sent =
        answer.outcome === 'replayed'
          ? answer.sent
          : answer.outcome === 'appended' && proofOf.has(entry.recordId)
            ? (JSON.parse(entry.body) as UnifiedRecord).sent
            : undefined;
      if (sent !== undefined) durableProofs.set(entry.recordId, { ...sent, recordId: entry.recordId });
      if ('changed' in answer && answer.changed === true) changedRows.push(entry);
    };
    // A line the log cannot store at all (it throws even written alone) is not the store failing: the head is known and the line
    // is answered below by ONE gap in its place, so it is neither retried for ever nor allowed to fail its neighbours.
    const unstorable = (write: PromiseSettledResult<TailAppendResult>): boolean =>
      write.status === 'fulfilled' && !write.value.ok && write.value.error.kind === 'unstorable';
    headUnknown = written.some(write => !unstorable(write) && (write.status !== 'fulfilled' || !write.value.ok));
    written.forEach((write, index) => {
      if (write.status === 'fulfilled' && write.value.ok) accept(write.value.value, entries[index] as TailEntry);
    });
    // The signal is this ingest's token. Late completions cannot checkpoint or publish state/proofs.
    if (signal.aborted) return timedOut();
    const lines: TailEntry[] = [];
    for (const [index, write] of written.entries()) {
      if (unstorable(write)) {
        lines.push(entries[index] as TailEntry);
        continue;
      }
      if (write.status === 'rejected' || !write.value.ok) return logFailure();
      if (write.value.value.outcome === 'appended') stored += 1;
      else duplicates += 1;
    }
    let dropped = 0;
    for (const line of lines) {
      // One stable gap in the line's place: the same line seen again (a lost checkpoint, a restart) is the same gap, once.
      const record = gapRecord({ reason: 'too-large' }, JSON.stringify([key, 'unstorable', line.recordId]));
      const entry = entryOf(record);
      headUnknown = true;
      let answer: TailAppendResult;
      try {
        answer = await deps.log.append(entry, group);
      } catch {
        return logFailure();
      }
      if (!answer.ok) return logFailure();
      headUnknown = false;
      accept(answer.value, entry);
      if (signal.aborted) return timedOut();
      if (answer.value.outcome === 'appended') stored += 1;
      else duplicates += 1;
      // The line has no row: it is not remembered as seen and the checkpoint names the gap instead.
      const at = masked.findIndex(held => held.recordId === line.recordId);
      if (at >= 0) masked.splice(at, 1);
      masked.push(record);
      dropped += 1;
    }
    let rewritten = 0;
    if (changedRows.length > 0) {
      // Stable record ids keep their first immutable body. Announce discarded changed content with ONE stable gap,
      // even if saving this checkpoint fails and the changed batch is offered again.
      const record = gapRecord(
        { reason: 'source-rotated' },
        JSON.stringify([key, 'rewritten', changedRows.map(entry => [entry.recordId, entry.body])]),
      );
      const entry = entryOf(record);
      headUnknown = true;
      let answer: TailAppendResult;
      try {
        answer = await deps.log.append(entry, group);
      } catch {
        return logFailure();
      }
      if (!answer.ok) return logFailure();
      headUnknown = false;
      accept(answer.value, entry);
      if (signal.aborted) return timedOut();
      if (answer.value.outcome === 'appended') stored += 1;
      else duplicates += 1;
      masked.push(record);
      rewritten = 1;
    }
    // No row to anchor the progress to: remember it and let it wait for company, instead of one transaction per input.
    // An input that asks to be durable is the exception: it is saved before it is answered.
    const durable = source.source === 'protocol' && source.durable === true;
    if (
      !durable &&
      fresh.length === 0 &&
      merged.length === 0 &&
      (deps.checkpointEveryMs ?? CHECKPOINT_COALESCE_MS) > 0
    ) {
      // Nothing changed (the same look again, a repeat of the turn): there is nothing to save, so nothing is written.
      const unchanged = changed.length === 0 && withoutLookCount(next) === withoutLookCount(checkpoint);
      table = staged;
      checkpoint = next;
      conversation.commit(masked, via);
      if (!unchanged) waiting();
      return finished();
    }
    const saved = await deps.log.checkpoint({
      ferret: deps.ferret,
      sourceOffset: next.transcriptOffset,
      cursors: serialized,
      registers: savedRegisters(staged.snapshot()),
      records: masked.map(record => ({
        recordId: record.recordId,
        seenVia: [...new Set([...(record.seenVia ?? []), via])],
        ...(durableProofs.has(record.recordId) ? { sent: durableProofs.get(record.recordId) } : {}),
      })),
    });
    if (!saved.ok) return logFailure();
    // The log HAS this state now, so memory takes it even when the deadline fell during the save: durable state must never
    // be ahead of memory. The caller (a timed-out lane) has already been answered; its tap re-reads `position(file)`.
    dirty = false;
    table = staged;
    checkpoint = next;
    conversation.commit(masked, via);
    return finished();
  };
  const settle = (request: DeliverRequest, result: AttemptSettled['result']): void =>
    notify(settledListeners, { sendId: request.sendId, n: request.attempt.n, result });
  const safeSettlement = (result: AttemptSettled['result']): AttemptSettled['result'] => {
    if (result.result === 'acked') return result;
    return result.result === 'refused'
      ? { result: 'refused', reason: 'the channel refused the send' }
      : {
          result: 'unknown',
          reason: 'the channel could not confirm the send',
          ...(result.key === undefined ? {} : { key: result.key }),
        };
  };

  return {
    ingest: async input => {
      // What the ingest asked a masker that asks elsewhere is let go the moment it is over, whichever way it ended.
      const ran = await runTranslate(signal => translate(input, signal));
      return ran.ok ? ran.value : err(ran.error);
    },
    registers: () => table.snapshot(),
    select: async file => {
      const ran = await runTranslate(signal => select(file, signal));
      return ran.ok ? ran.value : err(ran.error);
    },
    cursor: source => checkpoint.sources[source]?.cursor,
    reader: source => checkpoint.sources[source]?.reader,
    currentFile: () => selectedSource()?.file,
    currentReads: () => selectedSource()?.reads,
    skipping: (file, identity) => {
      const held = checkpoint.sources[transcriptKey(file)];
      return held?.discarding === true && (identity === undefined || held.identity === identity);
    },
    position: (file, identity) => {
      const held = checkpoint.sources[transcriptKey(file)];
      if (identity !== undefined && held?.identity !== identity) return 0;
      if (held !== undefined) return held.offset;
      return Object.keys(checkpoint.sources).some(isTranscriptKey) ? 0 : checkpoint.transcriptOffset;
    },
    proof: (file, identity) => {
      const held = checkpoint.sources[transcriptKey(file)];
      if (held === undefined || (identity !== undefined && held.identity !== identity)) return undefined;
      return held.proof;
    },
    flush,
    run: (lane, task) => lanes.run(lane, task),
    deliver: request => {
      void lanes
        .run('send', () => deps.channel.deliver(request))
        .then(ran => {
          if (ran.ok) return settle(request, safeSettlement(ran.value));
          if (ran.error.kind === 'busy') return settle(request, { result: 'refused', reason: 'the send lane is full' });
          // A deadline that fell while the send still WAITED for a slot: it never began, so nothing left (S-3).
          if (ran.error.kind === 'timeout' && ran.error.queued === true)
            return settle(request, { result: 'refused', reason: 'the send waited too long for a free slot' });
          settle(request, {
            result: 'unknown',
            reason:
              ran.error.kind === 'timeout'
                ? 'the channel did not answer in time'
                : 'the channel could not confirm the send',
          });
        });
      return Promise.resolve();
    },
    onSettled: listener => {
      settledListeners.add(listener);
      return () => void settledListeners.delete(listener);
    },
    onProof: listener => {
      proofListeners.add(listener);
      return () => void proofListeners.delete(listener);
    },
  };
}
