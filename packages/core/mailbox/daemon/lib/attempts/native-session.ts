import type { FerretTailView, SendProof, TailSendAccess } from '@ferretry/core-ferrets/contract';
import type { Clock } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import type { SerialExecutor } from '../../../contract/serial-ports.ts';
import { AttemptLedger, type AttemptLedgerDeps, type AttemptStore, type SendStatus } from './ledger.ts';
import { NativeProofs } from './native-proofs.ts';
import { TypedProofs } from './typed-proofs.ts';
import { AttemptProjection } from './projection.ts';
import type { SendEntry } from './rules.ts';

interface NativeStore extends AttemptStore {
  pendingProjections(): Promise<readonly SendEntry[]>;
  acknowledgeProjection(expected: SendEntry): Promise<boolean>;
}

interface TypedSession {
  readonly prepare: NonNullable<AttemptLedgerDeps['prepareTyped']>;
  readonly idleBeforeHand: NonNullable<AttemptLedgerDeps['idleBeforeHand']>;
  readonly emptyIdle: () => Promise<
    { readonly processIdentity: string; readonly at: Instant; readonly queueEmpty: true } | undefined
  >;
  readonly orderedTyped: () => boolean;
}

/** One ferret's native send graph. Admission and durable public ownership belong to its caller. */
export class NativeSession {
  private readonly proofs: NativeProofs | TypedProofs;
  private readonly ledger: AttemptLedger;
  private readonly projection: AttemptProjection;
  private readonly typed: TypedSession | undefined;
  private readonly store: NativeStore;
  private readonly stopDrained: (() => void) | undefined;
  private active = 0;
  private generation = 0;
  private stopped = false;

  constructor(deps: {
    readonly view: FerretTailView;
    readonly port: TailSendAccess;
    readonly store: NativeStore;
    readonly clock: Pick<Clock, 'after' | 'nowMs'>;
    readonly serial: SerialExecutor;
    readonly proofWindowMs: number;
    readonly typed?: TypedSession;
    readonly processIdentity: () => Promise<string | undefined>;
    readonly beforeHand: (sendId: string) => Promise<boolean>;
    readonly project: (entry: SendEntry) => Promise<boolean>;
    /** Exact receipt names arriving after publication; runs in the same retry queue as public fate/effects. */
    readonly alias?: (proof: SendProof) => Promise<void>;
    /** Reject foreign receipts before they consume space in the public publication retry queue. */
    readonly wantsAlias?: (proof: SendProof) => boolean;
    readonly warn: (message: string) => void;
  }) {
    this.typed = deps.typed;
    this.store = deps.store;
    this.projection = new AttemptProjection({
      clock: deps.clock,
      store: deps.store,
      apply: deps.project,
      idle: async () => await this.unfollowIdle(),
      warn: () => deps.warn('a Tail publication could not finish; its queued work will retry'),
    });
    const alias =
      deps.alias === undefined
        ? undefined
        : (proof: SendProof) => {
            if (deps.wantsAlias !== undefined && !deps.wantsAlias(proof)) return;
            this.projection.publishAlias(async () => await deps.alias!(proof));
          };
    let ledgerReady = false;
    let earlyGap = false;
    this.proofs =
      deps.typed === undefined
        ? new NativeProofs(deps.view, deps.port, alias)
        : new TypedProofs(deps.view, deps.port, alias, () => {
            if (ledgerReady) this.ledger.sourceGap();
            else earlyGap = true;
          });
    const typed = this.proofs instanceof TypedProofs ? this.proofs : undefined;
    this.ledger = new AttemptLedger({
      port: this.proofs.port,
      store: deps.store,
      evidence: this.proofs,
      texts: typed ?? { textOf: () => undefined },
      nativeKeysOnly: true,
      ...(deps.typed === undefined
        ? {}
        : {
            prepareTyped: deps.typed.prepare,
            idleBeforeHand: deps.typed.idleBeforeHand,
            process: {
              get id() {
                return typed?.lastSource() ?? 'unscoped';
              },
              get orderedTyped() {
                return deps.typed!.orderedTyped();
              },
            },
          }),
      clock: deps.clock,
      serial: deps.serial,
      proofWindowMs: deps.proofWindowMs,
      gate: { open: () => deps.port.up() },
      beforeHand: deps.beforeHand,
      processIdentity: deps.processIdentity,
      onAnomaly: deps.warn,
    });
    ledgerReady = true;
    if (earlyGap) this.ledger.sourceGap();
    // The approved callback carries only a file path. Follow it, but it supplies no source-identity proof.
    this.stopDrained = deps.typed === undefined ? undefined : deps.port.onDrained(() => {});
    this.changed();
  }

  send(request: {
    readonly sendId: string;
    readonly text: string;
    readonly channel: 'mcp-channel' | 'app-server' | 'typed';
    readonly matchWords?: string;
  }): Promise<SendStatus> {
    return this.followWork(async () => await this.ledger.send({ ...request, order: [request.channel] }));
  }

  /** Stored receipts were replayed into the ledger before this can turn a handed attempt into uncertainty. */
  async recover(): Promise<void> {
    await this.followWork(async () => {
      await this.ledger.recover();
      this.changed();
    });
  }

  release(): Promise<void> {
    return this.followWork(async () => await this.ledger.release());
  }

  /** Only a different known process's whole-empty positive look can clear the overflow word barrier. */
  async idle(): Promise<void> {
    if (this.typed === undefined || (await this.store.snapshot()).wordsUntrusted === null) return;
    const witness = await this.typed.emptyIdle();
    if (witness !== undefined) await this.ledger.resetWordsAfterIdle(witness);
  }

  /** Connected to this ferret's store by its one owner; a missed wake still leaves durable projection debt. */
  changed(): void {
    this.generation += 1;
    this.projection.wake();
  }

  private async followWork<T>(work: () => Promise<T>): Promise<T> {
    if (this.stopped) throw new Error('the Tail send session is stopped');
    this.active += 1;
    this.generation += 1;
    this.proofs.follow();
    try {
      return await work();
    } finally {
      this.active -= 1;
      this.changed();
    }
  }

  private async unfollowIdle(): Promise<void> {
    if (this.stopped || this.active > 0) return;
    const generation = this.generation;
    if ((await this.store.pending()).length > 0 || (await this.store.pendingProjections()).length > 0) return;
    if (!this.stopped && this.active === 0 && this.generation === generation) this.proofs.unfollow();
  }

  aliases(recordId: string): readonly string[] {
    return this.proofs.aliases(recordId);
  }

  dispose(): void {
    this.stopped = true;
    this.generation += 1;
    this.stopDrained?.();
    this.ledger.dispose();
    this.proofs.dispose();
    this.projection.dispose();
  }
}
