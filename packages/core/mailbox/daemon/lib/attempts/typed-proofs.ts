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
  private readonly stop: () => void;
  private stopped = false;

  constructor(
    private readonly view: FerretTailView,
    upstream: SendPort,
    alias?: (proof: SendProof) => void,
    private readonly gap?: () => void,
  ) {
    this.native = new NativeProofs(view, upstream, alias);
    this.stop = view.subscribe(event => {
      if (event.type === 'reset') this.gap?.();
      else if (event.record.kind === 'turn' && event.record.recordId.startsWith('gap:')) this.gap?.();
      else if (complete(event.record)) {
        for (const listener of this.listeners) this.tell(listener, event.record);
      }
    });
    if (view.all().some(record => record.kind === 'turn' && record.recordId.startsWith('gap:'))) this.gap?.();
    this.port = {
      deliver: this.native.port.deliver,
      onSettled: this.native.port.onSettled,
      onProof: listener => {
        if (this.stopped) return () => {};
        const stop = this.native.port.onProof(listener);
        this.listeners.add(listener);
        for (const record of view.all()) if (complete(record)) this.tell(listener, record);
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

  dispose(): void {
    this.stopped = true;
    this.stop();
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
