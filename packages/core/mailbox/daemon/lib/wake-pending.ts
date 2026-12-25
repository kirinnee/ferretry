import type { FerretId } from '@ferretry/core-ferrets/contract';
import { parseSessionId, type SendRecord } from '../../contract/index.ts';
import type { MailboxParts } from '../mailbox-api.ts';

/**
 * Whether a send of this ferret is still to be typed or still being typed: accepted or queued, held back, or typed into the
 * composer and not submitted. A delivered or a finished one is not.
 */
export const stillToType = (send: Pick<SendRecord, 'held' | 'typedNotSent'> & { readonly fate: string }): boolean =>
  send.typedNotSent === true || send.held === true || send.fate === 'accepted' || send.fate === 'queued';

/**
 * THE MAILBOX'S ANSWER TO "IS ANYTHING STILL TO BE TYPED TO THIS FERRET" (the second method of `ferrets.wake`'s value): `some`
 * when its queue holds a message or any send is still to be typed, `none` when both were read and say no, `unknown` when
 * either could not be read. Only `none` lets the over-without-done judge ask a helper anything.
 */
export async function pendingFor(parts: () => MailboxParts, ferret: FerretId): Promise<'none' | 'some' | 'unknown'> {
  try {
    const { queue, ledger } = parts();
    const id = parseSessionId(ferret);
    const [queued, sends] = await Promise.all([queue.list(id), ledger.list(id)]);
    return queued.length > 0 || sends.some(stillToType) ? 'some' : 'none';
  } catch {
    return 'unknown';
  }
}
