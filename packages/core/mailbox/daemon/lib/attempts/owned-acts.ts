import {
  SendRefused,
  type LedgerRecord,
  type SendLedger,
  type SerialExecutor,
  type SessionId,
} from '../../../contract/index.ts';
import type { SendEntry } from './rules.ts';
import { lastAttempt } from './rules.ts';
import type { TailActGate } from './guarded-acts.ts';

export interface OwnedSnapshot {
  readonly row?: LedgerRecord | undefined;
  readonly entry?: SendEntry | undefined;
  readonly checked: boolean;
}
export type InspectOwned = <T>(
  ferret: SessionId,
  sendId: string,
  work: (snapshot: OwnedSnapshot) => Promise<T>,
) => Promise<T>;
type Decision<T> = { readonly ordinary: true } | { readonly ordinary: false; readonly value: T };

/** Tail and untouched ordered rows never reach an old pane act, even through an automatic service caller. */
export class OwnedSendActs {
  constructor(
    private readonly deps: {
      readonly ledger: SendLedger;
      readonly inspect: InspectOwned;
      readonly clock: { now(): string };
      readonly changed: (ferret: SessionId) => void;
    },
  ) {}

  readonly gate: TailActGate = {
    reattempt: async (id, sendId, _options, ordinary, lane) =>
      await this.owned(id, sendId, lane, ordinary, async () => {
        throw new SendRefused(
          `send ${sendId} is owned by its delivery attempt; an uncertain send needs a person's new-id Retry`,
        );
      }),
    cancel: async (id, sendId, ordinary, lane) =>
      await this.owned(id, sendId, lane, ordinary, async snapshot => {
        const { row, entry, checked } = snapshot;
        if (row.fate === 'cancelled') return row;
        const last = entry === undefined ? undefined : lastAttempt(entry);
        if (row.fate === 'delivered' || last?.phase === 'proven')
          throw new SendRefused(`send ${sendId} has already been received and cannot be taken back`);
        const untouched =
          row.owner === 'mailbox' ||
          (checked && (entry === undefined || last?.phase === 'prepared' || last?.phase === 'refused'));
        const kept = await this.deps.ledger.settle(id, sendId, {
          fate: 'cancelled',
          fateAt: this.deps.clock.now(),
          cancelEffect: untouched ? 'not_in_pane' : undefined,
          untyped: undefined,
          typedNotSent: undefined,
          deadlineAt: undefined,
          retryable: undefined,
          noticesOwed: undefined,
        });
        if (kept?.fate !== 'cancelled') throw new Error('the take-back could not be committed');
        this.deps.changed(id);
        return kept;
      }),
    submit: async (id, sendId, ordinary, lane) =>
      await this.owned(id, sendId, lane, ordinary, async () => {
        throw new SendRefused(`send ${sendId} cannot be pressed through the pane; use Retry if it is unconfirmed`);
      }),
    resubmit: async (id, sendId, ordinary, lane) => await this.owned(id, sendId, lane, ordinary, async () => undefined),
    resubmitStuck: async (id, sendId, ordinary, lane) =>
      await this.owned(id, sendId, lane, ordinary, async () => 'refused' as const),
  };

  private managed(row: LedgerRecord | undefined): row is LedgerRecord {
    return (
      row !== undefined &&
      (row.owner === 'tail' ||
        (row.owner === 'mailbox' && row.untyped === true && (row.fate === 'accepted' || row.fate === 'queued')))
    );
  }

  private async owned<T>(
    ferret: SessionId,
    sendId: string,
    lane: SerialExecutor,
    ordinary: () => Promise<T>,
    work: (snapshot: OwnedSnapshot & { readonly row: LedgerRecord }) => Promise<T>,
  ): Promise<T> {
    if (!this.managed((await this.deps.ledger.list(ferret)).find(row => row.sendId === sendId)))
      return await ordinary();
    const decision: Decision<T> = await lane.run(
      ferret,
      async () =>
        await this.deps.inspect(ferret, sendId, async (snapshot): Promise<Decision<T>> => {
          if (!this.managed(snapshot.row)) return { ordinary: true };
          return { ordinary: false, value: await work({ ...snapshot, row: snapshot.row }) };
        }),
    );
    // The ordinary service takes this SAME lane itself. Never nest it after a row ceased to be managed while waiting.
    return decision.ordinary ? await ordinary() : decision.value;
  }
}
