import type { FerretTailView, SendProof, TailSendAccess } from '@ferretry/core-ferrets/contract';
import type { Clock } from '@ferretry/kernel/contract';
import type { SerialExecutor } from '../../../contract/serial-ports.ts';
import { AttemptLedger, type AttemptStore, type SendStatus } from './ledger.ts';
import { NativeProofs } from './native-proofs.ts';
import { AttemptProjection } from './projection.ts';
import type { SendEntry } from './rules.ts';

interface NativeStore extends AttemptStore {
  pendingProjections(): Promise<readonly SendEntry[]>;
  acknowledgeProjection(expected: SendEntry): Promise<boolean>;
}

/** One ferret's native send graph. Admission and durable public ownership belong to its caller. */
export class NativeSession {
  private readonly proofs: NativeProofs;
  private readonly ledger: AttemptLedger;
  private readonly projection: AttemptProjection;

  constructor(deps: {
    readonly view: FerretTailView;
    readonly port: TailSendAccess;
    readonly store: NativeStore;
    readonly clock: Pick<Clock, 'after' | 'nowMs'>;
    readonly serial: SerialExecutor;
    readonly proofWindowMs: number;
    readonly processIdentity: () => Promise<string | undefined>;
    readonly beforeHand: (sendId: string) => Promise<boolean>;
    readonly project: (entry: SendEntry) => Promise<boolean>;
    /** Exact receipt names arriving after publication; runs in the same retry queue as public fate/effects. */
    readonly alias?: (proof: SendProof) => Promise<void>;
    /** Reject foreign receipts before they consume space in the public publication retry queue. */
    readonly wantsAlias?: (proof: SendProof) => boolean;
    readonly warn: (message: string) => void;
  }) {
    this.projection = new AttemptProjection({
      clock: deps.clock,
      store: deps.store,
      apply: deps.project,
      warn: () => deps.warn('a Tail publication could not finish; its queued work will retry'),
    });
    this.proofs = new NativeProofs(
      deps.view,
      deps.port,
      deps.alias === undefined
        ? undefined
        : proof => {
            if (deps.wantsAlias !== undefined && !deps.wantsAlias(proof)) return;
            this.projection.publishAlias(async () => await deps.alias!(proof));
          },
    );
    this.ledger = new AttemptLedger({
      port: this.proofs.port,
      store: deps.store,
      evidence: this.proofs,
      // Stage A's native receipts are keyed. No matching text can stand in for a native receipt lost at restart.
      texts: { textOf: () => undefined },
      nativeKeysOnly: true,
      clock: deps.clock,
      serial: deps.serial,
      proofWindowMs: deps.proofWindowMs,
      gate: { open: () => deps.port.up() },
      beforeHand: deps.beforeHand,
      processIdentity: deps.processIdentity,
      onAnomaly: deps.warn,
    });
    this.changed();
  }

  send(request: {
    readonly sendId: string;
    readonly text: string;
    readonly channel: 'mcp-channel' | 'app-server';
    readonly matchWords?: string;
  }): Promise<SendStatus> {
    return this.ledger.send({ ...request, order: [request.channel] });
  }

  /** Stored receipts were replayed into the ledger before this can turn a handed attempt into uncertainty. */
  async recover(): Promise<void> {
    await this.ledger.recover();
    this.changed();
  }

  release(): Promise<void> {
    return this.ledger.release();
  }

  /** Connected to this ferret's store by its one owner; a missed wake still leaves durable projection debt. */
  changed(): void {
    this.projection.wake();
  }

  aliases(recordId: string): readonly string[] {
    return this.proofs.aliases(recordId);
  }

  dispose(): void {
    this.ledger.dispose();
    this.proofs.dispose();
    this.projection.dispose();
  }
}
