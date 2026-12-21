import type {
  AttemptResult,
  AttemptSettled,
  ChannelKind,
  DeliverRequest,
  SendPort,
  SendProof,
} from '@ferretry/core-ferrets/contract';
import { fixedClock } from '@ferretry/kernel/testing';
import type { Instant } from '@ferretry/std';
import { KeyedSerialExecutor } from '../../../contract/index.ts';
import {
  AttemptLedger,
  type AttemptEvidence,
  type AttemptLedgerDeps,
  type AttemptStore,
  type BufferedProof,
  type Evidence,
  type RecordTexts,
  type WordBarrier,
} from '../../../daemon/lib/attempts/ledger.ts';
import { type SendEntry, isFinished } from '../../../daemon/lib/attempts/rules.ts';

type RecordSource = NonNullable<ReturnType<NonNullable<RecordTexts['sourceOf']>>>;

/** A store that keeps entries in memory and says every write it saw, so a test can read the order of writes. */
export class MemoryStore implements AttemptStore {
  readonly entries = new Map<string, SendEntry>();
  readonly writes: SendEntry[] = [];
  wordsUntrusted: number | null = null;
  wordBarrier: WordBarrier | null = null;
  proofGapUntil: Instant | null = null;
  sourceGapThrough = 0;
  proofs: readonly BufferedProof[] = [];
  proofWrites = 0;
  put(entry: SendEntry): Promise<void> {
    this.writes.push(entry);
    this.entries.delete(entry.sendId);
    this.entries.set(entry.sendId, entry);
    return Promise.resolve();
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
  }> {
    return Promise.resolve({
      entries: [...this.entries.values()],
      wordsUntrusted: this.wordsUntrusted,
      wordBarrier: this.wordBarrier,
      proofGapUntil: this.proofGapUntil,
      sourceGapThrough: this.sourceGapThrough,
      proofs: this.proofs,
    });
  }
  updateProofs(add: readonly BufferedProof[], remove: readonly string[]): Promise<void> {
    this.proofWrites += 1;
    const next = new Map(this.proofs.map(proof => [proof.recordId, proof]));
    for (const recordId of remove) next.delete(recordId);
    for (const proof of add) next.set(proof.recordId, proof);
    this.proofs = [...next.values()];
    return Promise.resolve();
  }
  async putGroup(
    entries: readonly SendEntry[],
    wordsUntrusted?: number | null,
    wordBarrier?: WordBarrier | null,
    proofGapUntil?: Instant | null,
    sourceGapThrough?: number,
  ): Promise<void> {
    for (const entry of entries) await this.put(entry);
    if (wordsUntrusted !== undefined) this.wordsUntrusted = wordsUntrusted;
    if (wordBarrier !== undefined) this.wordBarrier = wordBarrier;
    if (proofGapUntil !== undefined) this.proofGapUntil = proofGapUntil;
    if (sourceGapThrough !== undefined) this.sourceGapThrough = Math.max(this.sourceGapThrough, sourceGapThrough);
  }
}

/** A tail's send port the test drives: it records every request and answers when told to. */
class FakePort implements SendPort {
  readonly requests: DeliverRequest[] = [];
  /** Called when a request arrives; lets a test see what was on disk at that instant. */
  onRequest: (request: DeliverRequest) => void | Promise<void> = () => undefined;
  private readonly settledListeners = new Set<(settled: AttemptSettled) => void>();
  private readonly proofListeners = new Set<(proof: SendProof) => void>();

  async deliver(request: DeliverRequest): Promise<void> {
    this.requests.push(request);
    await this.onRequest(request);
  }
  onSettled(listener: (settled: AttemptSettled) => void): () => void {
    this.settledListeners.add(listener);
    return () => void this.settledListeners.delete(listener);
  }
  onProof(listener: (proof: SendProof) => void): () => void {
    this.proofListeners.add(listener);
    return () => void this.proofListeners.delete(listener);
  }
  settle(request: DeliverRequest, result: AttemptResult): void {
    for (const listener of this.settledListeners) listener({ sendId: request.sendId, n: request.attempt.n, result });
  }
  proof(proof: SendProof): void {
    for (const listener of this.proofListeners) listener(proof);
  }
  listeners(): number {
    return this.settledListeners.size + this.proofListeners.size;
  }
}

export const proofOf = (key: string, recordId = `rec-${key}`): SendProof => ({ key, recordId, via: 'transcript' });

/** Lets every promise the ledger started run to the end. */
export const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
};

export interface Rig {
  readonly port: FakePort;
  readonly store: MemoryStore;
  readonly clock: ReturnType<typeof fixedClock>;
  readonly ledger: AttemptLedger;
  readonly texts: Map<string, string>;
  readonly sources: Map<string, RecordSource>;
  readonly anomalies: string[];
  evidence: Evidence | ((query: Parameters<AttemptEvidence['look']>[0]) => Promise<Evidence>);
  open: boolean;
}

export const WINDOW_MS = 60_000;

/** One ledger over fakes. `evidence` and `open` are read at the moment they are needed, so a test can change them. */
export function rig(over: Partial<AttemptLedgerDeps> = {}, store: MemoryStore = new MemoryStore()): Rig {
  const port = new FakePort();
  const clock = fixedClock();
  const texts = new Map<string, string>();
  const sources = new Map<string, RecordSource>();
  const anomalies: string[] = [];
  const state = { evidence: { kind: 'unknown' } as Rig['evidence'], open: true };
  const ledger = new AttemptLedger({
    port,
    store,
    clock,
    texts: { textOf: id => texts.get(id), sourceOf: id => sources.get(id) },
    serial: new KeyedSerialExecutor(),
    proofWindowMs: WINDOW_MS,
    gate: { open: () => state.open },
    onAnomaly: note => anomalies.push(note),
    evidence: {
      look: query => (typeof state.evidence === 'function' ? state.evidence(query) : Promise.resolve(state.evidence)),
    },
    ...over,
  });
  return {
    port,
    store,
    clock,
    ledger,
    texts,
    sources,
    anomalies,
    get evidence() {
      return state.evidence;
    },
    set evidence(value) {
      state.evidence = value;
    },
    get open() {
      return state.open;
    },
    set open(value) {
      state.open = value;
    },
  };
}

export const send = (
  r: Rig,
  sendId: string,
  order: readonly ChannelKind[] = ['mcp-channel', 'typed'],
  text = `words of ${sendId}`,
) => r.ledger.send({ sendId, text, order });
