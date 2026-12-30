import type { FerretId, PendingFacts } from '@ferretry/core-ferrets/contract';
import { type Instant, instantFromEpochMs } from '@ferretry/std';
import { parseSessionId, type QueuedMessage, type SendRecord } from '../../contract/index.ts';
import type { MailboxParts } from '../mailbox-api.ts';

/**
 * Whether a send of this ferret is still to be typed or still being typed: accepted or queued, held back, or typed into the
 * composer and not submitted. A delivered or a finished one is not.
 */
export const stillToType = (send: Pick<SendRecord, 'held' | 'typedNotSent'> & { readonly fate: string }): boolean =>
  send.typedNotSent === true || send.held === true || send.fate === 'accepted' || send.fate === 'queued';

/**
 * Whether a message of the queue is still to be typed. The queue LISTS EVERY message it ever had, the delivered and the read ones
 * too, so a list that is not empty says nothing. One typed and not proved yet (`unconfirmed`) is no longer to be typed: its
 * ledger row says when it was.
 */
const waitsInQueue = (message: Pick<QueuedMessage, 'state'>): boolean =>
  message.state === 'queued' || message.state === 'typing';

/** The part of a ledger row this answer reads. */
interface Row {
  readonly sendId: string;
  readonly fate: string;
  readonly held?: boolean | undefined;
  readonly typedNotSent?: boolean | undefined;
  readonly acceptedAt: string;
  /** A passive notice: written as delivered and never typed, so no turn began for it. */
  readonly passive?: boolean | undefined;
  readonly attemptAt?: string | undefined;
  readonly fateAt?: string | undefined;
  readonly from?: string | undefined;
  readonly senderKind?: string | undefined;
  readonly by?: { readonly kind: string; readonly feature?: string | undefined } | undefined;
}

/** The question the over-without-done judge itself put: not handed over by anybody else, and not new work. */
const isOwnQuestion = (row: Row): boolean => row.sendId.startsWith('over:');

/**
 * No new work for the ferret: the judge's own question and the Warden's. A monitor's wake IS work (it comes after a
 * `fy signal waiting`, a right answer to the question: the next turn that ends without done is asked once more). A sender not
 * named is work.
 */
const fromFerretry = (row: Row): boolean =>
  isOwnQuestion(row) || (row.by?.kind === 'ferretry' && row.by.feature === 'Warden');

/**
 * The owner's own words: typed to the ferret, or handed on by a part of Ferretry in the owner's name (an answer on the agenda, a
 * word on the board: `by.kind` is `owner`). Never a ferret's message and never one Ferretry wrote itself.
 */
const isOwners = (row: Pick<Row, 'from' | 'by'> & { readonly senderKind?: string | undefined }): boolean =>
  row.from === undefined && (row.by === undefined ? (row.senderKind ?? 'human') === 'human' : row.by.kind === 'owner');

/**
 * A row that was typed into the pane, as far as its fate says (a proof may be missing or late, so an unproven one counts too).
 * A passive notice is written as delivered and is never typed: no turn began for it. `timed_out` is a send that never reached the
 * ferret: either never typed (it lay in the queue until it ran out), or typed and proven not to have landed. No work came of
 * it, so it counts for nothing here either.
 */
const wasTyped = (row: Row): boolean =>
  row.passive !== true && (row.fate === 'delivered' || row.fate === 'unaccounted');

/** When it was TYPED: the attempt, never the later proof (a short turn can be over before the proof). */
const typedAt = (row: Row): number => Date.parse(row.attemptAt ?? row.fateAt ?? row.acceptedAt);

const newest = (instants: readonly number[]): Instant | undefined => {
  const known = instants.filter(at => !Number.isNaN(at));
  return known.length === 0 ? undefined : instantFromEpochMs(Math.max(...known));
};

/**
 * THE MAILBOX'S ANSWER TO "WHAT IS TO BE TYPED TO THIS FERRET, AND WHEN WAS THE LAST MESSAGE TYPED" (the second method of
 * `ferrets.wake`'s value): `pending` is `some` when a message of its queue or any send is still to be typed, `none` when
 * both were read and say no, `unknown` when either could not be read (and then no instant is named). The two instants are
 * those of the newest message typed into it: any but the judge's own question (`lastHandedAt`), and of those only the ones
 * that are not the Warden's (`lastWorkAt`); a passive notice was never typed and counts for neither. Only `none` lets the over-without-done judge ask a helper anything.
 */
export async function pendingFor(parts: () => MailboxParts, ferret: FerretId): Promise<PendingFacts> {
  try {
    const { queue, ledger } = parts();
    const id = parseSessionId(ferret);
    const [queued, sends] = await Promise.all([queue.list(id), ledger.list(id)]);
    const typed = sends.filter(wasTyped);
    const lastHandedAt = newest(typed.filter(row => !isOwnQuestion(row)).map(typedAt));
    const lastWorkAt = newest(typed.filter(row => !fromFerretry(row)).map(typedAt));
    const ownSends = sends.filter(isOwners);
    const ownQueued = queued.filter(({ from, by, sender }) => isOwners({ from, by, senderKind: sender }));
    const lastAt = newest([
      ...ownSends.map(row => Date.parse(row.acceptedAt)),
      // One that waited in the queue reached the ferret when it was typed, long after it was written.
      ...ownSends.filter(wasTyped).map(typedAt),
      ...ownQueued.map(message => Date.parse(message.enqueuedAt)),
    ]);
    return {
      owner: {
        waits: ownQueued.some(waitsInQueue) || ownSends.some(stillToType),
        ...(lastAt === undefined ? {} : { lastAt }),
      },
      pending: queued.some(waitsInQueue) || sends.some(stillToType) ? 'some' : 'none',
      ...(lastHandedAt === undefined ? {} : { lastHandedAt }),
      ...(lastWorkAt === undefined ? {} : { lastWorkAt }),
    };
  } catch {
    return { pending: 'unknown' };
  }
}
