import type { LedgerRecord, SendLedger, SendRecord, SendResult, SessionId } from '../../../contract/index.ts';
import type { SendProofGate } from './proof-gate.ts';
import type { TailActGate } from './guarded-acts.ts';

/** Private native composition; no request flag, force option or second public send door. */
export interface TailRouting {
  /** Before a turn document: native channels receive the full prose and need no unused pointer file. */
  offer(ferret: SessionId, row: LedgerRecord): Promise<SendResult | undefined>;
  /** Ordinary acceptance remains Mailbox-owned, serialized with native acceptance and ownership return. */
  acceptMailbox: SendLedger['accept'];
  /** An older pending native transport defers a newly accepted untouched Mailbox row, never its own words. */
  afterMailboxAccept(ferret: SessionId, row: LedgerRecord): Promise<SendResult | undefined>;
  /** Only the old Tracker's view is passive; public/durable rows retain their actual state. */
  trackerRows(ferret: SessionId, rows: readonly LedgerRecord[]): Promise<readonly LedgerRecord[]>;
  readonly proofs: SendProofGate;
  readonly acts?: TailActGate;
  readonly retry?: (ferret: SessionId, sendId: string, force: boolean) => Promise<SendRecord | undefined>;
}
