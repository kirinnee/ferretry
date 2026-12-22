import type { FerretTailView, SendPort, SendProof, TailRecord } from '@ferretry/core-ferrets/contract';
import type { AttemptEvidence, Evidence } from './ledger.ts';

const PROOFS_LIMIT = 1024;

/** Native receipts come from committed `sent` fields or this process's live proof events. Words supply no native key. */
export class NativeProofs implements AttemptEvidence {
  readonly port: SendPort;
  private readonly proofs = new Map<string, SendProof>();
  private readonly listeners = new Set<(proof: SendProof) => void>();
  private readonly stops = new Set<() => void>();
  private stopped = false;
  private stopView: (() => void) | undefined;

  constructor(
    private readonly view: FerretTailView,
    upstream: SendPort,
    private readonly alias?: (proof: SendProof) => void,
  ) {
    this.follow();
    this.stops.add(upstream.onProof(proof => this.remember(proof)));
    this.port = {
      deliver: async request => {
        if (this.stopped) throw new Error('the native proof follower is stopped');
        await upstream.deliver(request);
      },
      onSettled: listener => {
        if (this.stopped) return () => {};
        const stop = upstream.onSettled(listener);
        this.stops.add(stop);
        return () => {
          this.stops.delete(stop);
          stop();
        };
      },
      onProof: listener => {
        if (this.stopped) return () => {};
        this.listeners.add(listener);
        for (const proof of this.proofs.values()) this.tell(listener, proof);
        return () => {
          this.listeners.delete(listener);
        };
      },
    };
  }

  look(query: Parameters<AttemptEvidence['look']>[0]): Promise<Evidence> {
    if (this.stopped || query.attempt.channel === 'typed') return Promise.resolve({ kind: 'unknown' });
    const key = query.attempt.key ?? (query.attempt.channel === 'mcp-channel' ? query.sendId : undefined);
    const proof = key === undefined ? undefined : [...this.proofs.values()].find(proof => proof.key === key);
    return Promise.resolve(proof === undefined ? { kind: 'unknown' } : { kind: 'found', key, proof });
  }

  /** Explicit native keys are aliases of their canonical record; matching words never establish a name. */
  aliases(recordId: string): readonly string[] {
    return [...new Set([...this.proofs.values()].filter(proof => proof.recordId === recordId).map(proof => proof.key))];
  }

  /** Stop only the window subscription; late live exact keys still repair aliases. */
  unfollow(): void {
    this.stopView?.();
    this.stopView = undefined;
  }

  follow(): void {
    if (this.stopped || this.stopView !== undefined) return;
    const remember = (record: TailRecord, snapshot = false): void => {
      if (record.sent !== undefined) this.remember({ ...record.sent, recordId: record.recordId }, snapshot);
    };
    // Subscribe before the snapshot so no committed receipt falls between them.
    this.stopView = this.view.subscribe(event => {
      if (event.type === 'reset') this.proofs.clear();
      else remember(event.record);
    });
    for (const record of this.view.all()) remember(record, true);
  }

  dispose(): void {
    this.stopped = true;
    this.unfollow();
    for (const stop of this.stops) stop();
    this.stops.clear();
    this.listeners.clear();
    this.proofs.clear();
  }

  private remember(proof: SendProof, snapshot = false): void {
    if (this.stopped) return;
    const id = JSON.stringify([proof.recordId, proof.key]);
    const fresh = !this.proofs.has(id);
    this.proofs.set(id, proof);
    while (this.proofs.size > PROOFS_LIMIT) this.proofs.delete(this.proofs.keys().next().value!);
    if (fresh || !snapshot) for (const listener of this.listeners) this.tell(listener, proof);
    if (fresh && this.alias !== undefined) this.tell(this.alias, proof);
  }

  private tell(listener: (proof: SendProof) => void, proof: SendProof): void {
    try {
      listener(proof);
    } catch {
      /* A broken consumer cannot discard a committed receipt for another one. */
    }
  }
}
