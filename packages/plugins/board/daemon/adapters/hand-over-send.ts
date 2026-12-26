/**
 * The message that hands a unit's next step to its own agent (Work wiring W1, E6h item 7): sent STRAIGHT to that helper (never redirected to its
 * lead, as a board alert is), as ONE durable send named by the intent's key, and read back from the Mailbox's own send ledger.
 *
 * It is a THIN port: `record`, `send`, `retrySend`. It decides nothing about retrying. The Mailbox's send ledger is the ONLY store of a delivery's
 * attempts, backoff and exhaustion (`attempt`, `attemptAt` and the fate of each record), and this class only READS them into the one fact the
 * reconciler's `nextStep` is given:
 *
 * - `delivered` ends it; `accepted` / `queued` is `pending`: nothing is sent again.
 * - a failed fate (`unaccounted`, `timed_out`, `cancelled`) is `failed`, with the instant the ledger's own backoff allows the next retry
 *   ({@link backoffMs}, a minute, doubling), and `exhausted` after {@link MAX_ATTEMPTS} attempts.
 * - Conversation off, or a ledger that cannot be read, is `unknown`: the reconciler WAITS. It is never read as `none` ("nothing was sent"): a
 *   delivered message is never sent again, and a working helper is never stopped, because a ledger could not be read.
 * - A helper the Mailbox cannot find is `exhausted`: it cannot be reached for good.
 */
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { Delivery, HandOver } from '../lib/work/intent.ts';
import { sendIdOf } from './messages.ts';

/** The most attempts the Mailbox's ledger records for one hand-over before it is given up on. */
export const MAX_ATTEMPTS = 4;

/** The wait after attempt `n` before the ledger's next retry: a minute, doubling (1, 2, 4 minutes). */
export const backoffMs = (attempt: number): number => 60_000 * 2 ** Math.max(0, attempt - 1);

const FAILED = new Set(['unaccounted', 'timed_out', 'cancelled']);

export class HandOverSender implements HandOver {
  constructor(
    private readonly conversation: () => ConversationApi | undefined,
    private readonly diagnostics: { warn(message: string): void },
  ) {}

  async record(ferret: string, key: string): Promise<Delivery> {
    const api = this.conversation();
    const id = FerretIdSchema.safeParse(ferret);
    if (api === undefined) return { fate: 'unknown' };
    if (!id.success) return { fate: 'exhausted' };
    try {
      const record = await api.sendRecord(id.data, sendIdOf(key));
      // A send taken back before its key was typed shows as `accepted` + `withdrawn`: nothing was sent, so it is `none` (paced, then given up), never a wait without end.
      if (record === undefined || record.withdrawn === true) return { fate: 'none' };
      if (record.fate === 'delivered') return { fate: 'delivered' };
      if (!FAILED.has(record.fate)) return { fate: 'pending' };
      const attempt = record.attempt ?? 1;
      if (attempt >= MAX_ATTEMPTS) return { fate: 'exhausted' };
      const last = Date.parse(record.attemptAt ?? record.fateAt ?? record.acceptedAt);
      return { fate: 'failed', retryAt: last + backoffMs(attempt) };
    } catch (error) {
      this.diagnostics.warn(`the send ledger of ${ferret} could not be read: ${wordsOf(error)}`);
      return { fate: 'unknown' };
    }
  }

  async send(ferret: string, message: string, key: string): Promise<Delivery> {
    const api = this.conversation();
    const id = FerretIdSchema.safeParse(ferret);
    if (api === undefined) return { fate: 'unknown' };
    if (!id.success) return { fate: 'exhausted' };
    try {
      const sent = await api.send(id.data, { kind: 'board' }, { message, sendId: sendIdOf(key) });
      if (!sent.ok && sent.error.code === 'not_found') return { fate: 'exhausted' };
    } catch (error) {
      this.diagnostics.warn(`a hand-over for ${ferret} was not sent: ${wordsOf(error)}`);
    }
    return await this.record(ferret, key);
  }

  async retrySend(ferret: string, key: string): Promise<Delivery> {
    const api = this.conversation();
    const id = FerretIdSchema.safeParse(ferret);
    if (api === undefined) return { fate: 'unknown' };
    if (!id.success) return { fate: 'exhausted' };
    try {
      const again = await api.retrySend(id.data, sendIdOf(key));
      if (!again.ok && again.error.code === 'not_found') return { fate: 'exhausted' };
    } catch (error) {
      this.diagnostics.warn(`a hand-over retry for ${ferret} failed: ${wordsOf(error)}`);
    }
    return await this.record(ferret, key);
  }
}

const wordsOf = (error: unknown): string => String(error instanceof Error ? error.message : error);
