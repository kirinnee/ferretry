/**
 * The message that hands a unit's next step to its own agent (Work wiring W1, E6h item 7): sent STRAIGHT to that helper (never redirected to its
 * lead, as a board alert is), as ONE durable send named `work-next:<task>:<starts>`, and followed by Ferrets' own send fate, not by an
 * acknowledgement the board invented.
 *
 * - The Mailbox's send ledger is the durable record: the same name twice is one message, across daemon runs.
 * - `delivered` ends it. `accepted` / `queued` is pending: nothing is sent again. A failed fate (`unaccounted`, `timed_out`, `cancelled`) is retried
 *   by the Mailbox's own retry, no sooner than a growing wait after the last attempt and at most {@link MAX_ATTEMPTS} times; after that the agent is
 *   given up on (`gone`) and its step falls back to a new helper by the ordinary holder rule.
 * - A helper the Mailbox cannot find is `gone`. With Conversation off the message is held and read as `failed`: it is retried when it is back.
 */
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { DeliveryFate, HandOverDelivery } from '../lib/work/dispatch.ts';
import { sendIdOf } from './messages.ts';

/** The most times a failed hand-over send is retried before its agent is given up on. */
export const MAX_ATTEMPTS = 4;

/** The wait after attempt `n` before the next retry: a minute, doubling (1, 2, 4 minutes). */
const backoffMs = (attempt: number): number => 60_000 * 2 ** Math.max(0, attempt - 1);

const FAILED = new Set(['unaccounted', 'timed_out', 'cancelled']);

export class HandOverSender implements HandOverDelivery {
  constructor(
    private readonly conversation: () => ConversationApi | undefined,
    private readonly now: () => number,
    private readonly diagnostics: { warn(message: string): void },
  ) {}

  async send(ferret: string, message: string, key: string): Promise<DeliveryFate> {
    const api = this.conversation();
    const id = FerretIdSchema.safeParse(ferret);
    if (api === undefined) {
      this.diagnostics.warn(`a hand-over for ${ferret} was held: Conversation is off on this daemon`);
      return 'failed';
    }
    if (!id.success) return 'gone';
    try {
      const sent = await api.send(id.data, { kind: 'owner' }, { message, sendId: sendIdOf(key) });
      if (!sent.ok) return sent.error.code === 'not_found' ? 'gone' : 'failed';
      const fate = await this.fateOf(ferret, key);
      return fate === 'none' ? 'pending' : fate;
    } catch (error) {
      this.diagnostics.warn(
        `a hand-over for ${ferret} was not sent: ${String(error instanceof Error ? error.message : error)}`,
      );
      return 'failed';
    }
  }

  async fateOf(ferret: string, key: string): Promise<DeliveryFate | 'none'> {
    const api = this.conversation();
    const id = FerretIdSchema.safeParse(ferret);
    if (api === undefined || !id.success) return 'none';
    const record = await api.sendRecord(id.data, sendIdOf(key)).catch(() => undefined);
    if (record === undefined) return 'none';
    if (record.fate === 'delivered') return 'delivered';
    return FAILED.has(record.fate) ? 'failed' : 'pending';
  }

  async retry(ferret: string, key: string, intent?: Parameters<HandOverDelivery['retry']>[2]): Promise<DeliveryFate> {
    const api = this.conversation();
    const id = FerretIdSchema.safeParse(ferret);
    if (api === undefined || !id.success) return 'failed';
    const sendId = sendIdOf(key);
    const record = await api.sendRecord(id.data, sendId).catch(() => undefined);
    if (record === undefined) {
      if (intent === undefined) return 'failed';
      return (await intent.act(() => this.send(ferret, intent.message, key))) ?? 'failed';
    }
    if (record.fate === 'delivered') return 'delivered';
    if (!FAILED.has(record.fate)) return 'pending';
    const attempt = record.attempt ?? 1;
    if (attempt >= MAX_ATTEMPTS) return 'gone';
    const last = Date.parse(record.attemptAt ?? record.fateAt ?? record.acceptedAt);
    if (this.now() < last + backoffMs(attempt)) return 'failed';
    const effect = () => api.retrySend(id.data, sendId).catch(() => undefined);
    const again = intent === undefined ? await effect() : await intent.act(effect);
    if (again === undefined || !again.ok) return again?.error.code === 'not_found' ? 'gone' : 'failed';
    return again.value.fate === 'delivered' ? 'delivered' : FAILED.has(again.value.fate) ? 'failed' : 'pending';
  }
}
