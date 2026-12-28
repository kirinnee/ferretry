import { AGENT_ORIGIN, PERSON_ORIGIN } from '@ferretry/core-ferrets/contract';
import type { LedgerRecord, SendLedger, SendSettlement, SessionId } from '../../../contract/index.ts';
import { SendRetypeWithheld } from '../../../contract/index.ts';
import type { TypedSend } from '../../send-request.ts';
import { senderContext } from './sender-context.ts';

const eligible = (row: LedgerRecord | undefined): row is LedgerRecord =>
  row !== undefined &&
  row.owner !== 'tail' &&
  row.untyped === true &&
  (row.fate === 'accepted' || row.fate === 'queued');
const keyOf = (ferret: string, sendId: string): string => JSON.stringify([ferret, sendId]);

export interface MailboxResume {
  readonly row: LedgerRecord;
  readonly request: TypedSend;
  readonly words: { readonly text: string; readonly fromName?: string };
  readonly carry: { readonly block: string; readonly notices: readonly string[] };
  beforeBytes(shape: Pick<SendSettlement, 'path' | 'matchText' | 'turn'>): Promise<void>;
}

/** Reuses today's transport for exactly one never-typed public row; it grants no force or new acceptance. */
export class MailboxResumes {
  private readonly active = new Set<string>();
  constructor(
    private readonly deps: {
      readonly ledger: SendLedger;
      readonly clock: { now(): string };
      readonly local?: (ferret: SessionId) => Promise<boolean>;
    },
  ) {}

  /** The caller holds the SAME send lane as today's typing and acts for this whole call. */
  async insideLane<T>(
    ferret: SessionId,
    sendId: string,
    send: (resume: MailboxResume) => Promise<T>,
  ): Promise<T | undefined> {
    const read = async () => (await this.deps.ledger.list(ferret)).find(row => row.sendId === sendId);
    const row = await read();
    if (!eligible(row)) return undefined;
    if (this.deps.local !== undefined && !(await this.deps.local(ferret))) return undefined;
    const { sender } = senderContext(row);
    const request: TypedSend = {
      sendId,
      message: row.message,
      origin: sender === 'human' ? PERSON_ORIGIN : AGENT_ORIGIN,
      queued: true,
      ...(row.from === undefined ? {} : { senderSessionId: row.from }),
      ...(row.by === undefined ? {} : { by: row.by }),
      ...(row.attachmentIds === undefined ? {} : { attachmentIds: row.attachmentIds }),
      ...(row.attachmentNames === undefined ? {} : { attachmentNames: row.attachmentNames }),
      ...(row.replyExpected === undefined ? {} : { replyExpected: row.replyExpected }),
      ...(sender === 'daemon' ? { notice: true as const } : {}),
      ...(row.by?.kind === 'ferretry' && row.by.feature === 'Warden' ? { warden: true as const } : {}),
    };
    let claimed = false;
    const key = keyOf(ferret, sendId);
    this.active.add(key);
    try {
      return await send({
        row,
        request,
        words: { text: row.message, ...(row.fromName === undefined ? {} : { fromName: row.fromName }) },
        carry: { block: row.passiveBlock ?? '', notices: row.passiveNotices ?? [] },
        beforeBytes: async shape => {
          if (claimed) return;
          if (this.deps.local !== undefined && !(await this.deps.local(ferret)))
            throw new Error('this ferret no longer grants a local first delivery');
          if (!eligible(await read())) throw new Error('this Mailbox row no longer grants a first delivery');
          const marked = await this.deps.ledger.settle(ferret, sendId, {
            ...shape,
            untyped: undefined,
            attemptAt: this.deps.clock.now(),
            deadlineAt: undefined,
          });
          if (
            marked === undefined ||
            marked.untyped === true ||
            marked.owner === 'tail' ||
            (marked.fate !== 'accepted' && marked.fate !== 'queued')
          )
            throw new Error('the first delivery could not be marked');
          claimed = true;
        },
      });
    } finally {
      this.active.delete(key);
    }
  }

  /** A look that started before this first delivery cannot queue a stale automatic retype behind it. */
  async retry<T>(ferret: SessionId, sendId: string, run: () => Promise<T>): Promise<T> {
    if (this.active.has(keyOf(ferret, sendId)))
      throw new SendRetypeWithheld('the first delivery is still running', 'busy');
    return await run();
  }
}
