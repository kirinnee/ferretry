/**
 * One ferret's tail runtime (FT-7a): what turns a harness's input into the conversation and what carries an effect out.
 *
 * `ingest` runs in the `translate` lane, in this order: translate (pure) → mask → sort into new rows / sightings → write the
 * rows to the Tail log (one entry per row, batched by the log) → only then apply registers' changes, remember the records
 * and tell listeners about proofs. A failed write therefore leaves nothing remembered: the same input read again is
 * stored, never lost. Because every record carries the harness's own id, reading the same input twice is harmless (T2).
 *
 * Where the source stands is stored WITH the rows (S1): all rows of one input but the last carry the input's START, the
 * last carries its END, so a crash between two log batches resumes at the start and the log's unique ids drop what is
 * already there. A runtime started from a log passes that newest row's offset as `resumeAt`.
 *
 * The runtime is also the `SendPort` of its ferret: a send runs the harness channel in the `send` lane and is answered
 * exactly once as acked, refused or unknown. Stop, approval answers and tool calls run in their own lanes through `run`.
 */
import type { Clock } from '@ferretry/kernel/contract';
import type { DbFailure } from '@ferretry/kernel/worker-db';
import { type Result, epochMs, err, ok } from '@ferretry/std';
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
import { type LaneFailure, type LaneLimits, type LaneName, createLanes } from './lanes.ts';
import { createRegisterTable, savedRegisters } from './registers.ts';

/** A record whose JSON is longer than this is kept short (T5): 4 KiB of head, 4 KiB of tail, and where the whole of it is. */
export const BODY_KEEP_OVER = 64 * 1024;
const KEEP_EDGE = 4 * 1024;

export interface TailRuntimeDeps<E> {
  readonly ferret: FerretId;
  /** Names this Tail host start; registers are versioned by it. */
  readonly boot: string;
  readonly translator: Translator<E>;
  readonly masker: Masker;
  readonly log: Pick<TailLogWriter, 'append'>;
  readonly channel: Pick<HarnessChannel, 'deliver'>;
  readonly clock: Pick<Clock, 'after' | 'nowMs'>;
  /** The newest log row's source offset (`resume()` of the log reader); 0 for a ferret with no rows. */
  readonly resumeAt?: number;
  /** The translator cursor saved with that row. */
  readonly cursor?: TranslatorCursor;
  /** The registers a previous boot saved (parseSavedRegisters). */
  readonly restored?: RegisterSnapshot;
  readonly limits?: LaneLimits;
  /** How many record ids the conversation remembers. */
  readonly remember?: number;
}

export type IngestFailure =
  | LaneFailure
  | { readonly kind: 'translator'; readonly message: string }
  | { readonly kind: 'log'; readonly failure: DbFailure };

export interface Ingested {
  /** Rows written now. */
  readonly stored: number;
  /** Rows the log already held (a repeat of a stored batch, or an id it had). */
  readonly duplicates: number;
  /** Records already stored that this input only added a source to. */
  readonly merged: number;
  /** Gap markers among `stored`. */
  readonly gaps: number;
  readonly proofs: number;
  readonly changed: readonly RegisterName[];
  readonly cursor: TranslatorCursor;
  /** Where the source stands now. */
  readonly offset: number;
}

export type EffectLane = Exclude<LaneName, 'translate' | 'send'>;

export interface TailRuntime<E> extends SendPort {
  ingest(input: TranslatorInput<E>): Promise<Result<Ingested, IngestFailure>>;
  registers(): RegisterSnapshot;
  /** Runs a stop, an approval answer or a tool call in its own lane: a stuck send never delays it. */
  run<T>(lane: EffectLane, task: (signal: AbortSignal) => Promise<T>): Promise<Result<T, LaneFailure>>;
}

const messageOf = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

/** Never lets one listener's failure stop the others or the runtime. */
const notify = <T>(listeners: ReadonlySet<(value: T) => void>, value: T): void => {
  for (const listener of listeners)
    try {
      listener(value);
    } catch {
      // A listener's bug is its own; the answer was delivered to the others.
    }
};

export function createTailRuntime<E>(deps: TailRuntimeDeps<E>): TailRuntime<E> {
  const lanes = createLanes({ clock: deps.clock, ...(deps.limits === undefined ? {} : { limits: deps.limits }) });
  const conversation = createConversation(deps.remember);
  const table = createRegisterTable(deps.boot, deps.restored);
  const settledListeners = new Set<(settled: AttemptSettled) => void>();
  const proofListeners = new Set<(proof: SendProof) => void>();
  let position = deps.resumeAt ?? 0;
  let lastCursor = deps.cursor;

  /** T5: a body too long to log whole keeps its edges and says where the rest is. */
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

  const entriesOf = (
    records: readonly UnifiedRecord[],
    out: TranslatorOutput,
    start: number,
    end: number,
  ): TailEntry[] =>
    records.map((record, index) => {
      const last = index === records.length - 1;
      return {
        ferret: deps.ferret,
        recordId: record.recordId,
        kind: record.kind,
        body: JSON.stringify(record),
        atMs: record.at === undefined ? deps.clock.nowMs() : epochMs(record.at),
        sourceOffset: last ? end : start,
        ...(last ? { view: { registers: savedRegisters(table.snapshot()), cursors: out.cursor } } : {}),
      };
    });

  const translate = async (input: TranslatorInput<E>): Promise<Result<Ingested, IngestFailure>> => {
    const source = input.input;
    const via = source.source;
    let out: TranslatorOutput;
    try {
      out = deps.translator.translate({ ...input, cursor: input.cursor ?? lastCursor });
    } catch (cause) {
      return err({ kind: 'translator', message: messageOf(cause) });
    }
    const start = source.source === 'transcript' ? source.from : position;
    const end = start + out.consumed;
    const file = source.source === 'transcript' ? source.file : undefined;

    // Registers are what the harness shows now, so they move even when the write below must be retried.
    const changed = table.apply(maskOps(deps.masker, out.registers));

    const masked = [...out.gaps.map(gap => gapRecord(gap, out.cursor)), ...out.records].map(record =>
      shorten(maskRecord(deps.masker, record), via, file, start),
    );
    const { fresh, merged } = conversation.classify(masked, via);

    const written = await Promise.all(entriesOf(fresh, out, start, end).map(entry => deps.log.append(entry)));
    let stored = 0;
    let duplicates = 0;
    for (const result of written) {
      if (result.ok) {
        if (result.value.outcome === 'appended') stored += 1;
        else duplicates += 1;
      } else if (result.error.kind === 'conflict') {
        // The log already holds a batch of exactly these ids: they are stored.
        duplicates += 1;
      } else return err({ kind: 'log', failure: result.error });
    }

    conversation.commit(masked, via);
    position = end;
    lastCursor = out.cursor;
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

  return {
    ingest: async input => {
      const ran = await lanes.run('translate', () => translate(input));
      return ran.ok ? ran.value : err(ran.error);
    },
    registers: () => table.snapshot(),
    run: (lane, task) => lanes.run(lane, task),
    deliver: request => {
      void lanes
        .run('send', () => deps.channel.deliver(request))
        .then(ran => {
          if (ran.ok) return settle(request, ran.value);
          if (ran.error.kind === 'busy') return settle(request, { result: 'refused', reason: 'the send lane is full' });
          const why = ran.error.kind === 'timeout' ? 'the channel did not answer in time' : ran.error.message;
          settle(request, { result: 'unknown', reason: why });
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
