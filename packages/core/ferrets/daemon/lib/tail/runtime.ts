/**
 * One tail's translator, conversation and independent effect lanes. Rows carry only prior progress, then a checkpoint
 * atomically saves source-specific progress, staged registers and provenance. An append carries only the previous
 * transcript checkpoint: a crash or failed batch can replay rows by id, but never skip an earlier failure.
 */
import type { Clock } from '@ferretry/kernel/contract';
import { type DbFailure, requestDigest } from '@ferretry/kernel/worker-db';
import { type Result, epochMs, err, ok } from '@ferretry/std';
import { z } from 'zod';
import type {
  AttemptSettled,
  DeliverRequest,
  FerretId,
  HarnessChannel,
  RecordSourceKind,
  RegisterName,
  RegisterSnapshot,
  SendPort,
  SendProof,
  Translator,
  TranslatorCursor,
  TranslatorInput,
  TranslatorOutput,
  UnifiedRecord,
} from '../../../contract/index.ts';
import type { TailEntry, TailLogWriter } from '../tail-log/writer.ts';
import { type Masker, createConversation, gapRecord, maskOps, maskRecord } from './conversation.ts';
import { type LaneFailure, type LaneLimits, type LaneName, LANE_LIMITS, createLanes } from './lanes.ts';
import { createRegisterTable, savedRegisters } from './registers.ts';

export const BODY_KEEP_OVER = 64 * 1024;
const KEEP_EDGE = 4 * 1024;
const offsetSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const cursorSchema = z.string().max(16 * 1024);
const checkpointSchema = z.object({
  version: z.literal(1),
  transcriptOffset: offsetSchema,
  sources: z.record(
    z.string().regex(/^(protocol|pane|transcript:[a-f0-9]{64})$/),
    z.object({ offset: offsetSchema, cursor: cursorSchema }),
  ),
});
type Checkpoint = z.infer<typeof checkpointSchema>;

export interface TailRuntimeDeps<E> {
  readonly ferret: FerretId;
  readonly boot: string;
  readonly translator: Translator<E>;
  readonly masker: Masker;
  readonly log: Pick<TailLogWriter, 'append' | 'checkpoint'>;
  readonly channel: Pick<HarnessChannel, 'deliver'>;
  readonly clock: Pick<Clock, 'after' | 'nowMs'>;
  /** Transcript-byte resume point from the newest row; the checkpoint envelope includes every source's position. */
  readonly resumeAt?: number;
  /** Saved versioned source checkpoint envelope. Translator cursors belong to their individual source entries. */
  readonly cursor?: TranslatorCursor;
  readonly restored?: RegisterSnapshot;
  readonly limits?: LaneLimits;
  readonly remember?: number;
}

export type IngestFailure =
  | LaneFailure
  | { readonly kind: 'translator'; readonly message: string }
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
  run<T>(lane: EffectLane, task: (signal: AbortSignal) => Promise<T>): Promise<Result<T, LaneFailure>>;
}

/** Check decoded JSON strings too: escaping a secret in a cursor is not redaction. Never save a lossy masked cursor. */
function safeCursor(masker: Masker, cursor: string, maxLength = 16 * 1024): boolean {
  if (!z.string().max(maxLength).safeParse(cursor).success) return false;
  const pending = [cursor];
  let checked = 0;
  while (pending.length > 0) {
    if (++checked > 1024) return false;
    const text = pending.pop() as string;
    if (masker.mask(text) !== text) return false;
    // Scan every quoted token, including overwritten keys and nested serialized cursors. Parsing an object whole
    // would lose a secret in an earlier duplicate key. Each decoded token is checked and scanned in turn.
    for (const token of text.matchAll(/"(?:[^"\\]|\\.)*"/g)) {
      try {
        pending.push(JSON.parse(token[0]) as string);
      } catch {
        return false;
      }
    }
  }
  return true;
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

export function createTailRuntime<E>(deps: TailRuntimeDeps<E>): TailRuntime<E> {
  const limits = deps.limits ?? LANE_LIMITS;
  const lanes = createLanes({
    clock: deps.clock,
    limits: { ...limits, translate: { ...limits.translate, running: 1 } },
  });
  const conversation = createConversation(deps.remember);
  let table = createRegisterTable(deps.boot, deps.restored);
  const settledListeners = new Set<(settled: AttemptSettled) => void>();
  const proofListeners = new Set<(proof: SendProof) => void>();
  let checkpoint: Checkpoint = { version: 1, sources: {}, transcriptOffset: deps.resumeAt ?? 0 };
  if (deps.cursor !== undefined && safeCursor(deps.masker, deps.cursor, 64 * 1024)) {
    try {
      const parsed = checkpointSchema.safeParse(JSON.parse(deps.cursor));
      if (parsed.success) checkpoint = parsed.data;
    } catch {
      // An unreadable checkpoint starts at the transcript offset supplied by the log reader.
    }
  }

  const shorten = (
    record: UnifiedRecord,
    via: RecordSourceKind,
    file: string | undefined,
    at: number,
  ): UnifiedRecord => {
    const text = record.text;
    if (text === undefined || JSON.stringify(record).length <= BODY_KEEP_OVER) return record;
    return {
      ...record,
      text: `${text.slice(0, KEEP_EDGE)}\n…\n${text.slice(-KEEP_EDGE)}`,
      source: { via, ...(file === undefined ? {} : { file }), offset: at, length: text.length },
    };
  };
  const entryOf = (record: UnifiedRecord): TailEntry => ({
    ferret: deps.ferret,
    recordId: record.recordId,
    kind: record.kind,
    body: JSON.stringify(record),
    atMs: record.at === undefined ? deps.clock.nowMs() : epochMs(record.at),
    sourceOffset: checkpoint.transcriptOffset,
  });

  const translate = async (
    input: TranslatorInput<E>,
    signal: AbortSignal,
  ): Promise<Result<Ingested, IngestFailure>> => {
    if (signal.aborted) return timedOut();
    const source = input.input;
    const via = source.source;
    const file = source.source === 'transcript' ? source.file : undefined;
    const key = source.source === 'transcript' ? `transcript:${requestDigest(source.file)}` : via;
    const held = checkpoint.sources[key];
    const cursor = input.cursor ?? held?.cursor;
    if (cursor !== undefined && !safeCursor(deps.masker, cursor))
      return err({ kind: 'translator', message: 'the translator cursor is unsafe' });
    let out: TranslatorOutput;
    try {
      out = deps.translator.translate({ ...input, cursor });
    } catch {
      return err({ kind: 'translator', message: 'the translator could not read this input' });
    }
    if (!safeCursor(deps.masker, out.cursor))
      return err({ kind: 'translator', message: 'the translator cursor is unsafe' });
    const start = source.source === 'transcript' ? source.from : (held?.offset ?? 0);
    const end = start + out.consumed;
    if (!offsetSchema.safeParse(end).success || !offsetSchema.safeParse(out.consumed).success)
      return err({ kind: 'translator', message: 'the translator source progress is invalid' });
    const staged = table.fork();
    const changed = staged.apply(maskOps(deps.masker, out.registers));
    const anchor = JSON.stringify([key, source.source === 'transcript' ? start : (input.cursor ?? start)]);
    const masked = [...out.gaps.map((gap, index) => gapRecord(gap, anchor, index)), ...out.records].map(record =>
      shorten(maskRecord(deps.masker, record), via, file, start),
    );
    const { fresh, merged } = conversation.classify(masked, via);
    let stored = 0;
    let duplicates = 0;
    // Keep the writer's batching: no row carries the new cursor or offset. Even a later successful batch cannot
    // checkpoint past an earlier failed batch; every acknowledgement is checked before submitting the checkpoint.
    const written = await Promise.allSettled(fresh.map(async record => deps.log.append(entryOf(record))));
    // The signal is this ingest's token. Late completions cannot checkpoint or publish state/proofs.
    if (signal.aborted) return timedOut();
    for (const write of written) {
      if (write.status === 'rejected') return logFailure();
      const result = write.value;
      if (!result.ok && result.error.kind !== 'conflict') return logFailure();
      if (result.ok && result.value.outcome === 'appended') stored += 1;
      else duplicates += 1;
    }
    const next: Checkpoint = {
      version: 1,
      transcriptOffset: via === 'transcript' ? end : checkpoint.transcriptOffset,
      sources: { ...checkpoint.sources, [key]: { offset: end, cursor: out.cursor } },
    };
    const serialized = JSON.stringify(next);
    if (!safeCursor(deps.masker, serialized, 64 * 1024))
      return err({ kind: 'translator', message: 'the translator checkpoint is unsafe' });
    const saved = await deps.log.checkpoint({
      ferret: deps.ferret,
      sourceOffset: next.transcriptOffset,
      cursors: serialized,
      registers: savedRegisters(staged.snapshot()),
      records: masked.map(record => ({
        recordId: record.recordId,
        seenVia: [...new Set([...(record.seenVia ?? []), via])],
      })),
    });
    if (signal.aborted) return timedOut();
    if (!saved.ok) return logFailure();
    table = staged;
    checkpoint = next;
    conversation.commit(masked, via);
    for (const proof of out.proofs) notify(proofListeners, proof);
    return ok({
      stored,
      duplicates,
      merged: merged.length,
      gaps: out.gaps.length,
      proofs: out.proofs.length,
      changed,
      cursor: out.cursor,
      offset: end,
    });
  };
  const settle = (request: DeliverRequest, result: AttemptSettled['result']): void =>
    notify(settledListeners, { sendId: request.sendId, n: request.attempt.n, result });
  const safeSettlement = (result: AttemptSettled['result']): AttemptSettled['result'] => {
    if (result.result === 'acked') return result;
    return result.result === 'refused'
      ? { result: 'refused', reason: 'the channel refused the send' }
      : { result: 'unknown', reason: 'the channel could not confirm the send' };
  };

  return {
    ingest: async input => {
      const ran = await lanes.run('translate', signal => translate(input, signal));
      return ran.ok ? ran.value : err(ran.error);
    },
    registers: () => table.snapshot(),
    run: (lane, task) => lanes.run(lane, task),
    deliver: request => {
      void lanes
        .run('send', () => deps.channel.deliver(request))
        .then(ran => {
          if (ran.ok) return settle(request, safeSettlement(ran.value));
          if (ran.error.kind === 'busy') return settle(request, { result: 'refused', reason: 'the send lane is full' });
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
