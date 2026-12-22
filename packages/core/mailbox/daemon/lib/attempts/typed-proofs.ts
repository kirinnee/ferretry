import {
  RECORD_IDENTITY,
  type FerretTailView,
  type SendPort,
  type SendProof,
  type TailRecord,
} from '@ferretry/core-ferrets/contract';
import type { AttemptEvidence, Evidence, RecordTexts } from './ledger.ts';
import { NativeProofs } from './native-proofs.ts';

/** A word receipt needs the complete USER row and its own time and proved source. Native keys stay independent. */
const complete = (record: TailRecord): boolean =>
  record.kind === 'user' &&
  record.text !== undefined &&
  record.clipped === undefined &&
  record.at !== undefined &&
  Number.isFinite(Date.parse(record.at)) &&
  record.source !== undefined &&
  RECORD_IDENTITY.test(record.source.identity ?? '') &&
  Number.isSafeInteger(record.source.offset) &&
  record.source.offset >= 0 &&
  Number.isSafeInteger(record.source.length) &&
  record.source.length > 0;

/** The followed view supplies words; the native adapter alone supplies exact key aliases. No transcript is reread. */
export class TypedProofs implements RecordTexts, AttemptEvidence {
  readonly port: SendPort;
  readonly native: NativeProofs;
  private readonly listeners = new Set<(proof: SendProof) => void>();
  private stop: (() => void) | undefined;
  private stopped = false;
  private readonly heard = new WeakSet<TailRecord>();

  constructor(
    private readonly view: FerretTailView,
    upstream: SendPort,
    alias?: (proof: SendProof) => void,
    private readonly gap?: () => void,
  ) {
    this.native = new NativeProofs(view, upstream, alias);
    this.follow();
    this.port = {
      deliver: this.native.port.deliver,
      onSettled: this.native.port.onSettled,
      onProof: listener => {
        if (this.stopped) return () => {};
        const stop = this.native.port.onProof(listener);
        this.listeners.add(listener);
        for (const record of view.all()) if (complete(record) && record.sent === undefined) this.tell(listener, record);
        return () => {
          stop();
          this.listeners.delete(listener);
        };
      },
    };
  }

  textOf(recordId: string): string | undefined {
    const record = this.record(recordId);
    return record?.text;
  }

  look(query: Parameters<AttemptEvidence['look']>[0]): Promise<Evidence> {
    return this.native.look(query);
  }

  aliases(recordId: string): readonly string[] {
    return this.native.aliases(recordId);
  }

  /** Only the last complete USER's source, never a claim about which runner is alive now. */
  lastSource(): string | undefined {
    if (this.stopped) return undefined;
    return this.view.all().findLast(complete)?.source?.identity;
  }

  sourceOf(recordId: string): ReturnType<NonNullable<RecordTexts['sourceOf']>> {
    const record = this.record(recordId);
    return record === undefined
      ? undefined
      : {
          processId: record.source!.identity!,
          position: record.source!.offset,
          at: record.at!,
          // The record does not prove the runner's launch identity. Never stamp the currently running process onto it.
        };
  }

  unfollow(): void {
    this.stop?.();
    this.stop = undefined;
    this.native.unfollow();
  }

  follow(): void {
    if (this.stopped || this.stop !== undefined) return;
    this.native.follow();
    this.stop = this.view.subscribe(event => {
      if (event.type === 'reset') this.gap?.();
      else this.hear(event.record);
    });
    for (const record of this.view.all()) this.hear(record);
  }

  private hear(record: TailRecord): void {
    if (record.kind === 'turn' && record.recordId.startsWith('gap:')) this.gap?.();
    else if (complete(record) && record.sent === undefined && !this.heard.has(record)) {
      // The immutable window keeps these objects: refollowing it need not fill the event queue with old receipts.
      this.heard.add(record);
      for (const listener of this.listeners) this.tell(listener, record);
    }
  }

  dispose(): void {
    this.stopped = true;
    this.unfollow();
    this.native.dispose();
    this.listeners.clear();
  }

  private record(recordId: string): TailRecord | undefined {
    if (this.stopped) return undefined;
    return this.view.all().find(record => record.recordId === recordId && complete(record));
  }

  private tell(listener: (proof: SendProof) => void, record: TailRecord): void {
    try {
      listener({ key: record.recordId, recordId: record.recordId, via: 'transcript' });
    } catch {
      /* A failed consumer cannot discard another consumer's receipt. */
    }
  }
}
