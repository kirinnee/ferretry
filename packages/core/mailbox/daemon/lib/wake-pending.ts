import type { FerretId, PendingFacts } from '@ferretry/core-ferrets/contract';
import { type Instant, instantFromEpochMs } from '@ferretry/std';
import { parseSessionId, type SendRecord } from '../../contract/index.ts';
import type { MailboxParts } from '../mailbox-api.ts';

/**
 * Whether a send of this ferret is still to be typed or still being typed: accepted or queued, held back, or typed into the
 * composer and not submitted. A delivered or a finished one is not.
 */
export const stillToType = (send: Pick<SendRecord, 'held' | 'typedNotSent'> & { readonly fate: string }): boolean =>
  send.typedNotSent === true || send.held === true || send.fate === 'accepted' || send.fate === 'queued';

/** The part of a ledger row this answer reads. */
interface Row {
  readonly sendId: string;
  readonly fate: string;
  readonly held?: boolean | undefined;
  readonly typedNotSent?: boolean | undefined;
  readonly acceptedAt: string;
  readonly attemptAt?: string | undefined;
  readonly fateAt?: string | undefined;
  readonly by?: { readonly kind: string; readonly feature?: string | undefined } | undefined;
}

/** The question the over-without-done judge itself put (`over:`), and the monitor's wakes (`wake:`): Ferretry speaking for itself. */
const isOwnWake = (row: Row): boolean => row.sendId.startsWith('over:') || row.sendId.startsWith('wake:');

/** From Ferretry itself, and no new work for the ferret: the Warden's question, the monitor's wake. A sender not named is work. */
const fromFerretry = (row: Row): boolean =>
  isOwnWake(row) || (row.by?.kind === 'ferretry' && (row.by.feature === 'Warden' || row.by.feature === 'Monitor'));

/** A row that was typed into the pane, as far as its fate says (a proof may be missing or late, so an unproven one counts too). */
const wasTyped = (row: Row): boolean =>
  row.fate === 'delivered' || row.fate === 'unaccounted' || row.fate === 'timed_out';

/** When it was TYPED: the attempt, never the later proof (a short turn can be over before the proof). */
const typedAt = (row: Row): number => Date.parse(row.attemptAt ?? row.fateAt ?? row.acceptedAt);

const newest = (instants: readonly number[]): Instant | undefined => {
  const known = instants.filter(at => !Number.isNaN(at));
  return known.length === 0 ? undefined : instantFromEpochMs(Math.max(...known));
};

/**
 * THE MAILBOX'S ANSWER TO "WHAT IS TO BE TYPED TO THIS FERRET, AND WHEN WAS THE LAST MESSAGE TYPED" (the second method of
 * `ferrets.wake`'s value): `pending` is `some` when its queue holds a message or any send is still to be typed, `none` when
 * both were read and say no, `unknown` when either could not be read (and then no instant is named). The two instants are
 * those of the newest message typed into it: any but the judge's own question (`lastHandedAt`), and of those only the ones
 * that are not Ferretry speaking for itself (`lastWorkAt`). Only `none` lets the over-without-done judge ask a helper anything.
 */
export async function pendingFor(parts: () => MailboxParts, ferret: FerretId): Promise<PendingFacts> {
  try {
    const { queue, ledger } = parts();
    const id = parseSessionId(ferret);
    const [queued, sends] = await Promise.all([queue.list(id), ledger.list(id)]);
    const typed = sends.filter(wasTyped);
    const lastHandedAt = newest(typed.filter(row => !row.sendId.startsWith('over:')).map(typedAt));
    const lastWorkAt = newest(typed.filter(row => !fromFerretry(row)).map(typedAt));
    return {
      pending: queued.length > 0 || sends.some(stillToType) ? 'some' : 'none',
      ...(lastHandedAt === undefined ? {} : { lastHandedAt }),
      ...(lastWorkAt === undefined ? {} : { lastWorkAt }),
    };
  } catch {
    return { pending: 'unknown' };
  }
}
