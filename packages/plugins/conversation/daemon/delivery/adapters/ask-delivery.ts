import {
  type AskDelivery,
  AskFerretGoneError,
  AskFerretStoppedError,
  AskNotTypedError,
  type AskReceipt,
  type AskSendOptions,
} from '@ferretry/core-asks/contract/v2';
import type { ConversationApi } from '../../../contract/port.ts';
import { speakerOf } from '../lib/told-speaker.ts';

/** The refusals that mean "nothing was typed; try again": a draft is in the way, or the ferret is still starting. */
const NOT_TYPED_CODES: ReadonlySet<string> = new Set(['composer_occupied', 'session_launching']);

/** What the host reads of a ferret before a try that may not (or may only conditionally) start it: its state, and when that state began. */
export interface FerretLook {
  readonly state: 'running' | 'stopped' | 'unknown';
  /** When the state began (ISO instant), when known. */
  readonly since?: string;
  /** Why it stands stopped (the record's `cause.kind`): `stopped` is a decision (a person, the Warden, a limit); `start_failed` and the others are not. */
  readonly cause?: string;
}

const STOPPED_WAITS = 'the ferret is stopped, so the answer waits until it runs';
const NOT_KNOWN = 'session not found: no such ferret';

/** The send path's answer for a ferret it has no record of (`send-refusals.ts`: `not_found`). */
const GONE_CODE = 'not_found';

type Record_ = NonNullable<Awaited<ReturnType<ConversationApi['sendRecord']>>>;
type Queued = Awaited<ReturnType<ConversationApi['queue']>>['messages'][number];

/** What the mailbox holds for one answer: the id it stands under NOW, its ledger row and its queued message. */
interface Standing {
  readonly id: string;
  readonly record?: Record_;
  readonly message?: Queued;
}

/**
 * A row the tracker settled `timed_out` with `ferret_ended` was NEVER typed: the ledger keeps a send it could not type (the box could not be read), and
 * those two ends are the only writers of that pair. Like a row taken back it typed nothing and is not retryable: its id is spent.
 */
const neverTypedEnd = (record: Record_ | undefined): boolean =>
  record?.fate === 'timed_out' && record.unaccountedReason === 'ferret_ended';

/** How long an unproven landing stays pending, from its acceptance: the ledger often proves it a moment later (a slow start). */
const UNPROVEN_MS = 10 * 60_000;

/** Something was TYPED (or taken into the harness's own queue) under this id: a ledger row that was neither taken back nor a never-typed end. */
const typedOf = (standing: Standing): boolean =>
  standing.record !== undefined && standing.record.withdrawn !== true && !neverTypedEnd(standing.record);

/**
 * The id an answer stands under in the mailbox, READ FROM THE MAILBOX (so a restart counts the same): the owner's `sendId` is the first, and every
 * message that FAILED with nothing typed (its ledger row taken back or never written) is final under its id, so the answer goes again under the
 * next one (`<id>~2`, `<id>~3`, ...). A message that typed anything, waits, was delivered inside a combined turn (the ledger answers it by
 * `deliveredAs`), or was cancelled never gets a new id: that is "exactly once". A typed answer the owner RETRIED from the chat stands under the retry.
 */
async function standing(
  api: Pick<ConversationApi, 'sendRecord' | 'queue'>,
  ferret: string,
  sendId: string,
): Promise<Standing> {
  const queued = (await api.queue(ferret as never)).messages;
  const byId = new Map(queued.map(message => [message.id, message] as const));
  // The walk ends by itself: the queue AND the ledger are finite (every id is looked up exactly, and a never-typed end goes on without a message), so the
  // first id with nothing under it, or with a message that is alive, stops it.
  for (let k = 1; ; k += 1) {
    const id = k === 1 ? sendId : `${sendId}~${k}`;
    const record = await api.sendRecord(ferret as never, id);
    const message = byId.get(id);
    // A send nothing was typed for and that ended with its ferret: the id is spent, with or without a message in the queue (the mailbox would answer "ok").
    if (neverTypedEnd(record)) continue;
    const here: Standing = {
      id,
      ...(record === undefined ? {} : { record }),
      ...(message === undefined ? {} : { message }),
    };
    if (typedOf(here)) {
      // Typed but not proven (timed out, or unaccounted): the owner's own Retry made a CHILD of it, and what the child is, the answer is.
      if (record?.fate === 'timed_out' || record?.fate === 'unaccounted') {
        const child = queued.find(entry => entry.retryOf === id);
        if (child !== undefined) {
          const childRecord = await api.sendRecord(ferret as never, child.id);
          return { id: child.id, ...(childRecord === undefined ? {} : { record: childRecord }), message: child };
        }
      }
      return here;
    }
    // Nothing under this id yet (or a row taken back, the message gone from the queue): it starts here.
    if (message === undefined) return here;
    // Waiting, typing, delivered, read, unconfirmed, cancelled: the message is alive or ended by a person. Only `failed` leaves a new id.
    if (message.state !== 'failed') return here;
  }
}

/** What the ledger and the queue prove about the answer as it stands now. */
function receiptOf(now: Standing | undefined, nowMs: number): AskReceipt {
  if (now === undefined) return { state: 'pending' };
  const { record, message } = now;
  if (record !== undefined && typedOf(now)) {
    switch (record.fate) {
      case 'delivered':
        return { state: 'delivered' };
      case 'accepted':
      case 'queued':
        return { state: 'pending' };
      case 'unaccounted':
        // Every unproven landing is pending for ten minutes after it was accepted (the ledger keeps watching and often proves it), then it is said.
        return nowMs - Date.parse(record.acceptedAt) < UNPROVEN_MS
          ? { state: 'pending' }
          : { state: 'failed', reason: record.unaccountedReason ?? 'unaccounted' };
      default:
        return { state: 'failed', reason: record.fate };
    }
  }
  // Nothing typed (yet): the queue says where the message is. `failed` is not an end: the next try sends it again under a new id.
  if (message?.state === 'cancelled') return { state: 'failed', reason: 'cancelled' };
  return { state: 'pending' };
}

/**
 * `ask.delivery:ferret` over Conversation's own send path: the owner's answers reach a ferret as a QUEUED,
 * non-interrupting message, so the queue and the send ledger keep them idempotent under an id (a repeat finds the
 * first message and types nothing). Asks never types; it only calls this.
 *
 * `send` resolving means ACCEPTED, not arrived: the drainer reads `receipt` before it ends the row. A message that waits in the queue and then FAILS
 * (a money stop, a refused start) types nothing and keeps its id for ever, so a repeat under that id would be answered "ok" and typed never: the
 * answer goes again under the next id of the mailbox's own record.
 *
 * The caller is the owner, named Asks: the words are the delivery's ("[answer to ^A5 …]", the item's own texts), which a reader of what the owner
 * said must tell from what the owner typed. What the owner typed is read from Asks' own store.
 */
export function askDeliveryOf(
  api: Pick<ConversationApi, 'send' | 'sendRecord' | 'queue'>,
  /** Ferrets' `rosterComplete`: whether its roster is the WHOLE one. Without it, or while it says no, no ferret is ever called gone. */
  rosterComplete?: () => Promise<boolean>,
  /**
   * Whether the ferret is running, stopped or not known to Ferrets. Read only for a try that may not start it (`mayStart: false`); without it such a
   * try is refused, so an unwired host never starts a ferret by a waiting answer.
   */
  ferretState?: (ferret: string) => Promise<FerretLook>,
  /**
   * The clock, in epoch milliseconds: an unproven landing is only given up on after {@link UNPROVEN_MS}. Without it (an unwired host) no landing ever ages
   * into "failed": it stays pending, the careful side.
   */
  nowMs?: () => number,
): AskDelivery {
  /** The answer as the mailbox holds it, or `undefined` when that cannot be read (an unknown ferret, a failed read): the first id then. */
  const held = async (ferret: string, sendId: string): Promise<Standing | undefined> =>
    await standing(api, ferret, sendId).catch((): undefined => undefined);
  return {
    send: async (ferret, message, sendId, options?: AskSendOptions) => {
      const now = await held(ferret, sendId);
      // Something was typed (or taken into the harness's own queue) under the answer's id already: it is NOT sent again, whatever the ferret's state is
      // now. The receipt says whether it arrived, and the next look at the row is asked again. A message that WAITS in the queue (or typing, unconfirmed) is alive under
      // its id: asking again would only be answered "ok", so nothing is sent. A message the owner cancelled ends there too (the receipt says so).
      if (now !== undefined && (typedOf(now) || (now.message !== undefined && now.message.state !== 'failed'))) return;
      const id = now?.id ?? sendId;
      /** A try that may NOT start the ferret (a later try of a waiting answer; or one whose answer time cannot be read). */
      const strict = options?.mayStart === false;
      if (strict || options?.answeredAt !== undefined) {
        // The record is read before anything is sent. No look (no reader, or it failed) is NOT "stopped": nobody knows, so the item must not say so.
        // A plain refusal this try, nothing sent, looked at again next time.
        const look = await ferretState?.(ferret).catch((): undefined => undefined);
        if (look === undefined) throw new Error('the ferret could not be looked up, so the answer waits');
        if (look.state === 'unknown') {
          // Never the send path for a ferret nobody knows: right after a daemon start the ferrets are still loading, and a moment later the send
          // would find the stopped ferret and START it. A whole roster that does not hold it says "gone" (the drainer asks three times); else wait.
          if ((await rosterComplete?.().catch(() => false)) === true) throw new AskFerretGoneError(NOT_KNOWN);
          throw new Error('the ferret is not known yet (the ferrets are still loading), so the answer waits');
        }
        if (look.state === 'stopped') {
          // A waiting answer never STARTS a ferret: each try is the owner's own message, which the send path takes as "start it".
          if (strict) throw new AskFerretStoppedError(STOPPED_WAITS);
          // A try that may start it still does not when somebody DECIDED to stop it after the answer (`cause: stopped`: a person, the Warden, a limit):
          // a stop stays stopped. A ferret stopped before the answer is the one the answer meant to wake. A start of OURS that failed (`start_failed`,
          // a login that ended) sets the state time anew too, but it is nobody's decision, so the ten tries go on.
          const answered = Date.parse(options?.answeredAt ?? '');
          const stoppedAt = look.since === undefined ? Number.NaN : Date.parse(look.since);
          if (look.cause === 'stopped' && stoppedAt > answered) throw new AskFerretStoppedError(STOPPED_WAITS);
        }
      }
      // A ferret's own words (a refused item handed on to its lead) go as that ferret's message: the ledger, the header and every reader of
      // what the owner said then name the ferret, and no text in it can pass for the owner's.
      const sent =
        options?.from === undefined
          ? await api.send(
              ferret as never,
              { kind: 'owner', feature: speakerOf(sendId, message) },
              { message, sendId: id },
            )
          : await api.send(
              ferret as never,
              { kind: 'ferret', ferret: options.from as never },
              { message, sendId: id, label: 'action' },
            );
      if (sent.ok) return;
      if (NOT_TYPED_CODES.has(sent.error.code)) throw new AskNotTypedError(sent.error.message);
      // `not_found` alone proves nothing: a ferret whose record is damaged is missing from the roster while it LIVES, and the answer of the
      // owner would be thrown away. Only a roster that is the WHOLE one makes it "gone for good"; otherwise it is retried like any refusal.
      if (sent.error.code === GONE_CODE && (await rosterComplete?.().catch(() => false)) === true)
        throw new AskFerretGoneError(sent.error.message);
      // Refused, NOTHING typed, and the ferret now stands stopped (a folder away, a login that ended, a decision that refused the start): the answer
      // WAITS, and the item says so at this first try, not at the eleventh. A refusal that says it WAS typed (`unconfirmed`) is not that: the answer
      // is on its way, so no "stopped" line stands for it. The next tries may still start the ferret. A look that fails: the plain refusal.
      const after =
        sent.error.code === 'unconfirmed' ? undefined : await ferretState?.(ferret).catch((): undefined => undefined);
      if (after?.state === 'stopped') throw new AskFerretStoppedError(sent.error.message);
      throw new Error(sent.error.message);
    },
    // The queue owns ordering (a message waits in it until the composer can take it), so the composer is never the
    // reason to hold an answer back.
    composer: async () => 'empty',
    /** Whether the answer ARRIVED: the ledger's proof for the id it stands under, or the queue's word when nothing was typed (never "failed for ever"). */
    receipt: async (ferret, sendId): Promise<AskReceipt> => receiptOf(await held(ferret, sendId), nowMs?.() ?? 0),
  };
}
