import {
  type AskDelivery,
  AskFerretGoneError,
  AskFerretStoppedError,
  AskNotTypedError,
  type AskReceipt,
  type AskSendOptions,
} from '@ferretry/core-asks/contract/v2';
import type { ConversationApi } from '../../../contract/port.ts';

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

/**
 * `ask.delivery:ferret` over Conversation's own send path: the owner's answers reach a ferret as a QUEUED,
 * non-interrupting message, so the queue and the send ledger keep them idempotent under `sendId` (a repeat finds the
 * first message and types nothing). Asks never types; it only calls this.
 *
 * The caller is the owner: an agenda answer is the owner's own words.
 */
export function askDeliveryOf(
  api: Pick<ConversationApi, 'send' | 'sendRecord'>,
  /** Ferrets' `rosterComplete`: whether its roster is the WHOLE one. Without it, or while it says no, no ferret is ever called gone. */
  rosterComplete?: () => Promise<boolean>,
  /**
   * Whether the ferret is running, stopped or not known to Ferrets. Read only for a try that may not start it (`mayStart: false`); without it such a
   * try is refused, so an unwired host never starts a ferret by a waiting answer.
   */
  ferretState?: (ferret: string) => Promise<FerretLook>,
): AskDelivery {
  return {
    send: async (ferret, message, sendId, options?: AskSendOptions) => {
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
      const sent = await api.send(ferret as never, { kind: 'owner' }, { message, sendId });
      if (sent.ok) return;
      if (NOT_TYPED_CODES.has(sent.error.code)) throw new AskNotTypedError(sent.error.message);
      // `not_found` alone proves nothing: a ferret whose record is damaged is missing from the roster while it LIVES, and the answer of the
      // owner would be thrown away. Only a roster that is the WHOLE one makes it "gone for good"; otherwise it is retried like any refusal.
      if (sent.error.code === GONE_CODE && (await rosterComplete?.().catch(() => false)) === true)
        throw new AskFerretGoneError(sent.error.message);
      // Refused, and the ferret now stands stopped (a folder away, a login that ended, a decision that refused the start): the answer WAITS, and the item
      // says so at this first try, not at the eleventh. The next tries may still start it. A look that fails or says anything else: the plain refusal.
      const after = await ferretState?.(ferret).catch((): undefined => undefined);
      if (after?.state === 'stopped') throw new AskFerretStoppedError(sent.error.message);
      throw new Error(sent.error.message);
    },
    // The queue owns ordering (a message waits in it until the composer can take it), so the composer is never the
    // reason to hold an answer back.
    composer: async () => 'empty',
    receipt: async (ferret, sendId): Promise<AskReceipt> => {
      const record = await api.sendRecord(ferret as never, sendId);
      if (record === undefined) return { state: 'pending' };
      switch (record.fate) {
        case 'delivered':
          return { state: 'delivered' };
        case 'accepted':
        case 'queued':
          return { state: 'pending' };
        case 'unaccounted':
          return { state: 'failed', reason: record.unaccountedReason ?? 'unaccounted' };
        default:
          return { state: 'failed', reason: record.fate };
      }
    },
  };
}
