import {
  SendRefused,
  sendRecordView,
  type SendRecord,
  type LedgerRecord,
  type QueuedMessage,
  type SendLedger,
  type SerialExecutor,
  type SessionId,
  type SessionQueue,
} from '../../../contract/index.ts';

export type RetryChild =
  | { readonly kind: 'main'; readonly row: LedgerRecord }
  | { readonly kind: 'queue'; readonly message: QueuedMessage };

/** The queue accepted this new id; no route or receipt has yet been chosen by Main. */
export function retryChildView(child: RetryChild): SendRecord {
  if (child.kind === 'main') return sendRecordView(child.row);
  const row = child.message;
  return {
    v: 1,
    sendId: row.id,
    acceptedAt: row.enqueuedAt,
    acceptedTurn: 0,
    path: 'direct',
    message: row.text,
    attachmentIds: [...row.attachmentIds],
    ...(row.attachmentNames === undefined ? {} : { attachmentNames: [...row.attachmentNames] }),
    senderKind: row.sender,
    fate:
      row.state === 'cancelled'
        ? 'cancelled'
        : row.state === 'failed' || row.state === 'unconfirmed'
          ? 'unaccounted'
          : 'accepted',
    ...(row.from === undefined ? {} : { from: row.from }),
    ...(row.fromName === undefined ? {} : { fromName: row.fromName }),
    ...(row.by === undefined ? {} : { by: row.by }),
    ...(row.replyExpected === undefined ? {} : { replyExpected: row.replyExpected }),
  };
}

/** A person's retry is one NEW normal-door send. The original row and all of its facts stay unchanged. */
export class RetrySends {
  constructor(
    private readonly deps: {
      readonly ledger: Pick<SendLedger, 'list'>;
      readonly queue: Pick<SessionQueue, 'list'>;
      readonly serial: SerialExecutor;
      readonly mint: () => string;
      /** Fresh eligibility in the native ledger's lane, before minting; never held through physical submit. */
      readonly admit: (ferret: SessionId, sendId: string) => Promise<LedgerRecord>;
      readonly submit: (ferret: SessionId, source: LedgerRecord, sendId: string) => Promise<unknown>;
    },
  ) {}

  /** Only the already person-authorized act calls this; automatic old actors never get a new-id retry. */
  async retry(ferret: SessionId, sendId: string, force: boolean): Promise<RetryChild | undefined> {
    return await this.deps.serial.run(ferret, async () => {
      const rows = await this.deps.ledger.list(ferret);
      const source = rows.find(row => row.sendId === sendId);
      if (source?.owner !== 'tail') return undefined;
      const existing = this.child(rows, await this.deps.queue.list(ferret), sendId);
      if (existing !== undefined) return existing;
      if (!(source.fate === 'timed_out' && source.retryable === true) && (!force || source.fate !== 'unaccounted'))
        throw new SendRefused(`send ${sendId} may still have landed; send it again anyway to retry it`);
      const admitted = await this.deps.admit(ferret, sendId);
      if (
        admitted.sendId !== sendId ||
        admitted.owner !== 'tail' ||
        (!(admitted.fate === 'timed_out' && admitted.retryable === true) && !(force && admitted.fate === 'unaccounted'))
      )
        throw new SendRefused('this send no longer grants an explicit retry');
      const id = this.deps.mint();
      if (id === sendId) throw new Error('a retry must have its own new id');
      await this.deps.submit(ferret, admitted, id);
      const kept = this.child(await this.deps.ledger.list(ferret), await this.deps.queue.list(ferret), sendId);
      if (kept === undefined) throw new Error('the normal door did not retain this retry');
      return kept;
    });
  }

  private child(
    rows: readonly LedgerRecord[],
    queue: readonly QueuedMessage[],
    sendId: string,
  ): RetryChild | undefined {
    const candidates = new Map<string, RetryChild>();
    for (const message of queue) if (message.retryOf === sendId) candidates.set(message.id, { kind: 'queue', message });
    for (const row of rows) if (row.retryOf === sendId) candidates.set(row.sendId, { kind: 'main', row });
    if (candidates.size > 1)
      throw new SendRefused('this send already names more than one retry; no further send was made');
    return candidates.values().next().value;
  }
}
