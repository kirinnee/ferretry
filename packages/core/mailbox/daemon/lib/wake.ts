import { AGENT_ORIGIN, type FerretId } from '@ferretry/core-ferrets/contract';
import type { WakeDelivery, WakeReceipt } from '@ferretry/core-ferrets/contract';
import { type Instant, instantFromEpochMs } from '@ferretry/std';
import { QueueRefused, SendRefused, type SendResult, parseSessionId } from '../../contract/index.ts';
import type { MailboxParts } from '../mailbox-api.ts';
import { MailboxHostMissingError } from './host-slot.ts';
import { SessionSendError } from './delivery/mounts/session-send.ts';
import { pendingFor } from './wake-pending.ts';

const instantOf = (text: string | undefined): Instant | undefined =>
  text === undefined || Number.isNaN(Date.parse(text)) ? undefined : instantFromEpochMs(Date.parse(text));

/**
 * The instant a kept wake was TYPED into the pane: its ledger row's attempt time when the fate is delivered, or unaccounted
 * (typed and not proved yet: the fate is PROVED from the transcript later, and a short turn can end before that), or still
 * accepted while its queue message says it was handed over. The queue's own instant comes only AFTER the hand-over (the pane is
 * read again, a third of a second and more on a busy computer): a quick answer can end before it, and would then never be counted
 * as the answer. It stands only where no row says when. `undefined` when neither says (or neither can be read): the caller then
 * names no instant of its own.
 */
async function deliveredAtOf(parts: () => MailboxParts, ferret: FerretId, key: string): Promise<Instant | undefined> {
  try {
    const { queue, ledger } = parts();
    const id = parseSessionId(ferret);
    const sent = (await ledger.list(id)).find(record => record.sendId === key);
    if (sent?.fate === 'delivered' || sent?.fate === 'unaccounted') return instantOf(sent.attemptAt ?? sent.fateAt);
    const message = (await queue.list(id)).find(entry => entry.id === key);
    if (message?.state !== 'delivered' && message?.state !== 'read') return undefined;
    const typed = sent?.fate === 'accepted' && sent.untyped !== true && sent.held !== true ? sent.attemptAt : undefined;
    return instantOf(typed ?? message.stateAt);
  } catch {
    return undefined;
  }
}

/**
 * A wake that was TYPED and not yet proved (`unconfirmed`, on the first try and on each repeat of its key) is neither refused
 * nor lost: it sits in the box (`typedNotSent`, still `queued`) or it was typed and the helper may answer it already
 * (`delivered`, at the instant it was typed). Taking it for a refusal made the judge ask again and again. It always says
 * `unproven` with the send path's own words, so a caller that must know the ferret is awake still takes it for a failed wake.
 */
async function unconfirmedReceipt(
  parts: () => MailboxParts,
  ferret: FerretId,
  key: string,
  unproven: string,
): Promise<WakeReceipt> {
  const row = await parts()
    .ledger.list(parseSessionId(ferret))
    .then(rows => rows.find(record => record.sendId === key))
    .catch((): undefined => undefined);
  if (row?.typedNotSent === true) return { kind: 'accepted', sendId: key, state: 'queued', unproven };
  const at = row === undefined ? undefined : instantOf(row.attemptAt ?? row.fateAt);
  return { kind: 'accepted', sendId: key, state: 'delivered', ...(at === undefined ? {} : { at }), unproven };
}

/** Where a wake stands once the Mailbox kept it: still waiting its turn, or typed into the pane. */
const stateOf = (result: SendResult): 'queued' | 'delivered' =>
  result.disposition === 'queued' || result.disposition === 'queued-for-revive' ? 'queued' : 'delivered';

/** A refusal the Mailbox words itself: nothing was kept, and saying why is all a wake needs. */
const isRefusal = (error: unknown): error is Error =>
  error instanceof SessionSendError ||
  error instanceof SendRefused ||
  error instanceof QueueRefused ||
  error instanceof MailboxHostMissingError;

/**
 * THE MAILBOX'S ANSWER TO `ferrets.wake`: a woken ferret is told its wait is over by a queued message from Ferretry ·
 * Monitor, so the wake is on disk before it is answered, waits behind a draft or a dialog and is looked at again, shows on
 * the queue screen, and carries the receipt every other message does.
 *
 * `key` is the park's own (`wake:<session>:<since>`), the message's id in the queue and the send ledger, so a repeat (the
 * monitor's next tick, or a restart's retry) is the same message and never a second wake. A wake never revives a stopped
 * ferret, and one to a ferret the owner is chatting with is typed directly (a daemon message never waits in an owner's chat).
 * Built over `parts()`, which is lazy like every other act, so the send half is made on the first wake, not at boot.
 */
export function wakeDelivery(parts: () => MailboxParts): WakeDelivery {
  return {
    pendingFor: async ferret => await pendingFor(parts, ferret),
    owe: async (ferret, turn) => {
      try {
        await parts().send.owe(parseSessionId(ferret), turn.key, turn.text);
        return true;
      } catch {
        return false;
      }
    },
    wake: async (ferret: FerretId, request): Promise<WakeReceipt> => {
      try {
        const { send } = parts();
        const id = parseSessionId(ferret);
        const result =
          (await send.keptSend(id, request.key)) ??
          (await send.submit(id, { sendId: request.key, message: request.text, origin: AGENT_ORIGIN, monitor: true }));
        const state = stateOf(result);
        const at = state === 'delivered' ? await deliveredAtOf(parts, ferret, request.key) : undefined;
        return { kind: 'accepted', sendId: request.key, state, ...(at === undefined ? {} : { at }) };
      } catch (error) {
        if (error instanceof SessionSendError && error.failure === 'unconfirmed')
          return await unconfirmedReceipt(parts, ferret, request.key, error.message);
        if (isRefusal(error)) return { kind: 'refused', reason: error.message };
        throw error;
      }
    },
  };
}
