import { MAX_STATE_TAIL_BYTES, type StatePort } from '@ferretry/kernel/contract';
import type { TailDeliveryRequest } from '@ferretry/core-ferrets/contract';
import type { Instant } from '@ferretry/std';
import { AttemptsFile, type AttemptLine } from '../../contract/attempts.state.ts';
import type { AttemptStore, BufferedProof, WordBarrier } from '../lib/attempts/ledger.ts';
import { type SendEntry, isFinished, attemptText } from '../lib/attempts/rules.ts';

/** What the store needs of the kernel's state: one JSONL file, appended to, read in pieces and replaced whole. */
export type AttemptState = Pick<StatePort, 'append' | 'lines' | 'write'>;

export interface AttemptStoreOptions {
  /** The live coordinator clears this debt only after the public ledger and effects have committed. */
  readonly trackProjection?: boolean;
  /** Wake-up only; the durable debt, rather than this callback, owns the work. */
  readonly changed?: () => void;
  /** How many finished sends the file keeps when it is rewritten; the newest win. Unfinished sends are always kept. */
  readonly keepFinished?: number;
  /** How many lines past one per send the file may hold before it is rewritten. */
  readonly slackLines?: number;
}

const KEEP_FINISHED = 200;
const SLACK_LINES = 200;
/**
 * The writer never produces a file the reader refuses. Reading stops at MAX_STATE_TAIL_BYTES (64 MiB), so: past
 * COMPACT_AT the file is rewritten from the live sends; no append may take it past FILE_MAX; and a NEW send is accepted
 * only while the unresolved sends (which keep their prose while a claim is open) leave ACCEPT_LIVE bytes for their own moves.
 */
export const COMPACT_AT = 40 * 1024 * 1024;
export const FILE_MAX = 56 * 1024 * 1024;
export const ACCEPT_LIVE = 24 * 1024 * 1024;
if (!(ACCEPT_LIVE < COMPACT_AT && COMPACT_AT < FILE_MAX && FILE_MAX < MAX_STATE_TAIL_BYTES))
  throw new Error('byte bounds');

export const FULL_SENTENCE =
  'too many long unanswered messages are waiting for this ferret; wait for them to be answered, then send again';

/** The store holds as much unanswered text as it safely can. The caller tells the person; nothing was written. */
export class AttemptStoreFull extends Error {
  constructor() {
    super(FULL_SENTENCE);
    this.name = 'AttemptStoreFull';
  }
}

const encodedBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), 'utf8') + 1;
const RECORDS_LIMIT = 1024;

const rememberRecord = (records: Set<string>, recordId: string): void => {
  records.add(recordId);
  if (records.size > RECORDS_LIMIT) records.delete(records.values().next().value as string);
};
const rememberEntry = (records: Set<string>, entry: SendEntry): void => {
  for (const recordId of entry.discardedRecords ?? []) rememberRecord(records, recordId);
  for (const attempt of entry.attempts)
    if (attempt.phase === 'proven' && attempt.recordId !== undefined) rememberRecord(records, attempt.recordId);
};

/**
 * The attempt ledger's disk, on the kernel's state port: one JSON line per move, each the whole send, appended before the
 * move is believed (S-2). The file is read once, a piece at a time, when the store opens; it is replaced whole from the
 * live sends when it has grown past them, with the oldest finished sends dropped beyond the keep count.
 */
export class AttemptStateStore implements AttemptStore {
  private queue: Promise<unknown> = Promise.resolve();
  /** Encoded bytes of each live entry's newest line, and of the file as it stands. */
  private readonly sizes = new Map<string, number>();
  private bytes = 0;

  private constructor(
    private readonly state: AttemptState,
    private readonly ferret: string,
    private readonly entries: Map<string, SendEntry>,
    private lines: number,
    private readonly keepFinished: number,
    private readonly slackLines: number,
    private wordsUntrusted: number | null,
    private wordBarrier: WordBarrier | null,
    private proofGapUntil: Instant | null,
    private sourceGapThrough: number,
    private proofs: readonly BufferedProof[],
    private readonly consumedRecords: Set<string>,
    private readonly projection: Pick<AttemptStoreOptions, 'trackProjection' | 'changed'>,
  ) {}

  static async open(
    state: AttemptState,
    ferret: string,
    options: AttemptStoreOptions = {},
    /** The owner's already-checked read, so opening does not parse the same file twice. */
    records?: readonly AttemptLine[],
  ): Promise<AttemptStateStore> {
    const entries = new Map<string, SendEntry>();
    let lines = 0;
    let wordsUntrusted: number | null = null;
    let wordBarrier: WordBarrier | null = null;
    let proofGapUntil: Instant | null = null;
    let sourceGapThrough = 0;
    const proofs = new Map<string, BufferedProof>();
    const consumedRecords = new Set<string>();
    let bytes = 0;
    for await (const line of records ?? state.lines(AttemptsFile, ferret)) {
      lines += 1;
      bytes += encodedBytes(line);
      if ('entries' in line && line.wordsUntrusted !== undefined) wordsUntrusted = line.wordsUntrusted;
      if ('entries' in line) {
        if (line.wordBarrier !== undefined) wordBarrier = line.wordBarrier;
        if (line.proofGapUntil !== undefined) proofGapUntil = line.proofGapUntil;
        if (line.sourceGapThrough !== undefined) sourceGapThrough = Math.max(sourceGapThrough, line.sourceGapThrough);
        if (line.consumedRecords !== undefined) {
          consumedRecords.clear();
          for (const recordId of line.consumedRecords) rememberRecord(consumedRecords, recordId);
        }
        if (line.proofs !== undefined) {
          proofs.clear();
          for (const proof of line.proofs) proofs.set(proof.recordId, proof);
        }
        for (const recordId of line.removeProofs ?? []) proofs.delete(recordId);
        for (const proof of line.addProofs ?? []) proofs.set(proof.recordId, proof);
      }
      for (const entry of 'entries' in line ? line.entries : [line]) {
        entries.delete(entry.sendId);
        entries.set(entry.sendId, entry as SendEntry);
        rememberEntry(consumedRecords, entry as SendEntry);
      }
    }
    const store = new AttemptStateStore(
      state,
      ferret,
      entries,
      lines,
      options.keepFinished ?? KEEP_FINISHED,
      options.slackLines ?? SLACK_LINES,
      wordsUntrusted,
      wordBarrier,
      proofGapUntil,
      sourceGapThrough,
      [...proofs.values()],
      consumedRecords,
      options,
    );
    store.bytes = bytes;
    for (const entry of entries.values()) store.sizes.set(entry.sendId, encodedBytes(entry));
    await store.serial(() => store.compact());
    return store;
  }

  put(entry: SendEntry): Promise<void> {
    return this.serial(() => {
      const next = this.withExecution(entry);
      if (!this.entries.has(next.sendId) && this.refusal(encodedBytes(next)) !== undefined)
        throw new AttemptStoreFull();
      return this.save(next);
    });
  }

  /** Why a NEW send of this many encoded bytes cannot be taken now; absent when it can. */
  refusal(bytes: number): string | undefined {
    // Each send writes its whole entry several times (prepared, handed, acked...); leave room for those moves.
    return this.liveBytes() + bytes * 4 > ACCEPT_LIVE ? FULL_SENTENCE : undefined;
  }

  private liveBytes(): number {
    let total = 0;
    for (const size of this.sizes.values()) total += size;
    return total;
  }

  /** Room for one more line: rewrite when the file would pass COMPACT_AT; refuse the append past FILE_MAX. */
  private async reserve(bytes: number): Promise<void> {
    if (this.bytes + bytes > COMPACT_AT) {
      try {
        await this.compact(true);
      } catch (error) {
        if (this.bytes + bytes > FILE_MAX) throw error;
      }
    }
    if (this.bytes + bytes > FILE_MAX) throw new AttemptStoreFull();
  }

  private appended(bytes: number): void {
    this.bytes += bytes;
  }

  pendingProjections(): Promise<readonly SendEntry[]> {
    return Promise.resolve([...this.entries.values()].filter(entry => entry.projectionPending === true));
  }

  /** A later proof or fate cannot be acknowledged by a worker holding an earlier snapshot. */
  acknowledgeProjection(expected: SendEntry): Promise<boolean> {
    return this.serial(async () => {
      if (this.entries.get(expected.sendId) !== expected || expected.projectionPending !== true) return false;
      const { projectionPending: _pending, ...applied } = expected;
      await this.save(applied);
      return true;
    });
  }

  private executable(request: TailDeliveryRequest): SendEntry | undefined {
    const entry = this.entries.get(request.sendId);
    const attempt = entry?.attempts.at(-1);
    return entry !== undefined &&
      attemptText(entry) === request.text &&
      attempt?.n === request.n &&
      attempt.channel === request.channel &&
      attempt.phase === 'handed' &&
      attempt.execution === undefined
      ? entry
      : undefined;
  }

  canExecute(request: TailDeliveryRequest): Promise<boolean> {
    return Promise.resolve(this.executable(request) !== undefined);
  }

  /** The executor's permission is consumed in the same write chain as every proof and settlement. */
  claimExecution(request: TailDeliveryRequest): Promise<boolean> {
    return this.serial(async () => {
      const entry = this.executable(request);
      if (entry === undefined) return false;
      const attempt = entry.attempts.at(-1);
      await this.save({
        ...entry,
        attempts: entry.attempts.map(item => (item === attempt ? { ...item, execution: { started: true } } : item)),
      });
      return true;
    });
  }

  private withExecution(entry: SendEntry): SendEntry {
    const current = this.entries.get(entry.sendId);
    return {
      ...entry,
      ...(this.projection.trackProjection === true && isFinished(entry) ? { projectionPending: true as const } : {}),
      attempts: entry.attempts.map(attempt => {
        const execution = current?.attempts.find(
          item => item.n === attempt.n && item.channel === attempt.channel,
        )?.execution;
        return execution === undefined ? attempt : { ...attempt, execution };
      }),
    };
  }

  private async save(entry: SendEntry): Promise<void> {
    const size = encodedBytes(entry);
    await this.reserve(size);
    await this.state.append(AttemptsFile, entry, this.ferret);
    this.entries.delete(entry.sendId);
    this.entries.set(entry.sendId, entry);
    this.sizes.set(entry.sendId, size);
    this.appended(size);
    rememberEntry(this.consumedRecords, entry);
    this.lines += 1;
    try {
      await this.compact();
    } finally {
      if (entry.projectionPending === true) this.changed();
    }
  }

  private changed(): void {
    try {
      this.projection.changed?.();
    } catch {
      /* The committed debt survives a missed wake-up. */
    }
  }

  get(sendId: string): Promise<SendEntry | undefined> {
    return Promise.resolve(this.entries.get(sendId));
  }

  pending(): Promise<readonly SendEntry[]> {
    return Promise.resolve([...this.entries.values()].filter(entry => !isFinished(entry) || entry.words !== undefined));
  }

  snapshot(): Promise<{
    readonly entries: readonly SendEntry[];
    readonly wordsUntrusted: number | null;
    readonly wordBarrier: WordBarrier | null;
    readonly proofGapUntil: Instant | null;
    readonly sourceGapThrough: number;
    readonly proofs: readonly BufferedProof[];
    readonly consumedRecords: readonly string[];
  }> {
    return Promise.resolve({
      entries: [...this.entries.values()],
      wordsUntrusted: this.wordsUntrusted,
      wordBarrier: this.wordBarrier,
      proofGapUntil: this.proofGapUntil,
      sourceGapThrough: this.sourceGapThrough,
      proofs: this.proofs,
      consumedRecords: [...this.consumedRecords],
    });
  }

  updateProofs(add: readonly BufferedProof[], remove: readonly string[]): Promise<void> {
    return this.serial(async () => {
      const line = { entries: [], addProofs: add, removeProofs: remove };
      const size = encodedBytes(line);
      await this.reserve(size);
      await this.state.append(AttemptsFile, line, this.ferret);
      this.appended(size);
      const next = new Map(this.proofs.map(proof => [proof.recordId, proof]));
      for (const recordId of remove) next.delete(recordId);
      for (const proof of add) next.set(proof.recordId, proof);
      this.proofs = [...next.values()];
      this.lines += 1;
      await this.compact();
    });
  }

  putGroup(
    entries: readonly SendEntry[],
    wordsUntrusted?: number | null,
    wordBarrier?: WordBarrier | null,
    proofGapUntil?: Instant | null,
    sourceGapThrough?: number,
  ): Promise<void> {
    return this.serial(async () => {
      entries = entries.map(entry => this.withExecution(entry));
      const line = {
        entries: [...entries],
        ...(wordsUntrusted === undefined ? {} : { wordsUntrusted }),
        ...(wordBarrier === undefined ? {} : { wordBarrier }),
        ...(proofGapUntil === undefined ? {} : { proofGapUntil }),
        ...(sourceGapThrough === undefined ? {} : { sourceGapThrough }),
      };
      const size = encodedBytes(line);
      await this.reserve(size);
      await this.state.append(AttemptsFile, line, this.ferret);
      this.appended(size);
      for (const entry of entries) {
        this.entries.delete(entry.sendId);
        this.entries.set(entry.sendId, entry);
        this.sizes.set(entry.sendId, encodedBytes(entry));
        rememberEntry(this.consumedRecords, entry);
      }
      if (wordsUntrusted !== undefined) this.wordsUntrusted = wordsUntrusted;
      if (wordBarrier !== undefined) this.wordBarrier = wordBarrier;
      if (proofGapUntil !== undefined) this.proofGapUntil = proofGapUntil;
      if (sourceGapThrough !== undefined) this.sourceGapThrough = Math.max(this.sourceGapThrough, sourceGapThrough);
      this.lines += 1;
      try {
        await this.compact();
      } finally {
        if (entries.some(entry => entry.projectionPending === true)) this.changed();
      }
    });
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Replaces the file with the live sends once it has grown far past them, dropping the oldest finished ones. */
  private async compact(force = false): Promise<void> {
    if (!force && this.lines <= this.entries.size + this.slackLines && this.bytes <= COMPACT_AT) return;
    const finished = [...this.entries.values()].filter(
      entry => isFinished(entry) && entry.words === undefined && entry.projectionPending !== true,
    );
    const header = {
      entries: [],
      wordsUntrusted: this.wordsUntrusted,
      wordBarrier: this.wordBarrier,
      proofGapUntil: this.proofGapUntil,
      sourceGapThrough: this.sourceGapThrough,
      proofs: this.proofs,
      consumedRecords: [...this.consumedRecords],
    };
    const headerBytes = encodedBytes(header);
    const sizeOf = (entry: SendEntry): number => this.sizes.get(entry.sendId) ?? encodedBytes(entry);
    // Oldest finished sends go first: beyond the keep count, and then, while the live set is still too large, beyond it.
    const drop = new Set(finished.slice(0, Math.max(0, finished.length - this.keepFinished)));
    let total = headerBytes;
    for (const entry of this.entries.values()) if (!drop.has(entry)) total += sizeOf(entry);
    for (const entry of finished) {
      if (total <= COMPACT_AT / 2) break;
      if (!drop.has(entry)) {
        drop.add(entry);
        total -= sizeOf(entry);
      }
    }
    const kept = [...this.entries.values()].filter(entry => !drop.has(entry));
    // A JSONL file is replaced with an ARRAY of its lines (the port's own rule), whatever one line's shape is.
    await this.state.write(AttemptsFile, [header, ...kept] as never, this.ferret);
    for (const gone of drop) {
      this.entries.delete(gone.sendId);
      this.sizes.delete(gone.sendId);
    }
    this.lines = kept.length + 1;
    this.bytes = total;
  }
}
