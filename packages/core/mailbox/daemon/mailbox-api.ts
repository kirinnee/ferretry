import { err, milliseconds, ok } from '@ferretry/std';
import { ApiError, type KernelPorts } from '@ferretry/kernel/contract';
import { AGENT_ORIGIN, type LaunchOrigin, PERSON_ORIGIN } from '@ferretry/core-ferrets/contract';
import {
  carriedNoteId,
  type InterruptCause,
  type MailboxApi,
  type MailboxCaller,
  parseSessionId,
  sendRecordFor,
  sendRecordView,
  type SendLedger,
  type SessionQueue,
  type SentDraftClearer,
  type QueuedMessage,
  QueueRefused,
} from '../contract/index.ts';
import type { QueueAuthor } from '../contract/index.ts';
import type { MountRoute } from './lib/api.ts';
import { messageWithAttachments } from './lib/attachments-delivery.ts';
import { type ScriptOf, sessionSendRoutes, SessionSendError } from './lib/delivery/mounts/session-send.ts';
import { SendsPager } from './lib/delivery/sends-pager.ts';
import { SendsUnderWay } from './send-serial.ts';
import { lapSince, type SendLaps, SLOW_SEND_MS, timeInto } from './send-timing.ts';
import type { buildSendHalf, UnwiredSend } from './send-half.ts';
import { actRefusal, refusalCode, sendActRefusal } from './lib/send-refusals.ts';
import { passiveState } from './lib/passive-lead.ts';

/** How long a cancel or an edit waits for a send of its id that is on its way in, before it says so; below the page's own limit for asking. */
const UNDER_WAY_WAIT_MS = 15_000;

/** What the send half hands over, and the queue it and the routes read: everything the port and the routes need. */
export interface MailboxParts {
  readonly kernel: KernelPorts;
  readonly send: ReturnType<typeof buildSendHalf>;
  readonly queue: Pick<SessionQueue, 'list' | 'edit' | 'cancel'>;
  readonly ledger: SendLedger;
}

/**
 * Who a send on the PORT is for: the owner is a person; a ferret, and the Warden speaking, are agents (the Warden has no
 * ferret behind it). The caller the kernel bound the port to is the only source: a request field names nothing here.
 */
const originOfCaller = (caller: MailboxCaller): LaunchOrigin =>
  caller.kind === 'owner'
    ? PERSON_ORIGIN
    : caller.kind === 'ferret'
      ? { kind: 'agent', ferret: caller.ferret }
      : AGENT_ORIGIN;

/** The send half of the Mailbox's port: every act on a message that is not the queue's own. */
export function sendApi({
  kernel,
  send,
  queue,
  ledger,
}: MailboxParts): Omit<MailboxApi, 'queue' | 'editQueued' | 'cancelQueued'> {
  const { prepared, sendActs, interruptOutcome, mayGo, deliverAttachments, submit, keptSend, records, lookFirst } =
    send;
  const { deliverer } = send;
  return {
    send: async (ferret, caller, request) => {
      // LOG-ONLY: where a slow send's time went, in whole ms (see `send.timing` below). Nothing here changes what a send does.
      const startedMs = kernel.clock.nowMs();
      // This request's own record, handed down on the request and logged from here: no other send can touch it.
      const laps: SendLaps = {};
      const timed = async <T>(step: string, run: () => Promise<T>): Promise<T> =>
        await timeInto(kernel.clock, laps, step, run);
      let counted: string | undefined;
      try {
        const kept = await timed(
          'keptSendMs',
          async () =>
            await keptSend(
              ferret,
              request.sendId,
              false,
              (caller.kind === 'warden' || caller.kind === 'agenda' || caller.kind === 'git-accounts') &&
                caller.delivery !== undefined,
            ),
        );
        if (kept !== undefined) return ok(kept);
        // Asked before an id is minted or the text is prepared: a refused send runs no transform and spends nothing.
        mayGo(request);
        const delivered = await timed(
          'attachmentsMs',
          async () => await deliverAttachments(ferret, request.attachmentIds, request.message, request.attachmentNames),
        );
        const minted = request.sendId ?? String(kernel.ids.mint('send'));
        // The chat knows a note by its id. Each one is its own: an account that goes a second time is told again.
        const sendId =
          request.sendId === undefined && caller.kind === 'git-accounts' && caller.delivery === 'with-next'
            ? carriedNoteId('git-accounts', minted)
            : minted;
        counted = sendId;
        return ok(
          await submit(ferret, {
            sendId,
            timing: laps,
            message: messageWithAttachments(
              await timed('transformMs', async () => await prepared(ferret, request.message)),
              delivered,
            ),
            ...(request.attachmentIds === undefined ? {} : { attachmentIds: request.attachmentIds }),
            ...(request.label === undefined ? {} : { label: request.label }),
            ...(request.now === undefined ? {} : { now: request.now }),
            ...(request.replyExpected === undefined ? {} : { replyExpected: request.replyExpected }),
            // Who the send is for follows the caller the port was given: the owner is a person; a ferret and the Warden are agents.
            origin: originOfCaller(caller),
            // The route and the port follow one rule: a ferret is the message's SENDER, never a different target's rule.
            ...(caller.kind === 'ferret' ? { senderSessionId: caller.ferret } : {}),
            ...(caller.kind === 'warden'
              ? { warden: true as const, ...(caller.delivery === 'live-lead' ? { liveLead: true as const } : {}) }
              : {}),
            // A part of Ferretry sending in the owner's name says so: the ledger and the queue then record who it was.
            ...(caller.kind === 'owner' && caller.feature !== undefined
              ? { by: { kind: 'owner' as const, feature: caller.feature } }
              : {}),
            ...(caller.kind === 'agenda'
              ? { agenda: true as const, ...(caller.delivery === 'with-next' ? { withNext: true as const } : {}) }
              : {}),
            ...(caller.kind === 'loops' ? { loops: true as const } : {}),
            ...(caller.kind === 'board' ? { board: true as const } : {}),
            // Terminals' one notice rides the daemon-notice path (the failed-send notice's), recorded as the daemon's and chipped Terminals.
            ...(caller.kind === 'terminals' ? { notice: true as const, terminals: true as const } : {}),
            ...(caller.kind === 'git-accounts'
              ? {
                  notice: true as const,
                  gitAccounts: true as const,
                  ...(caller.delivery === 'with-next' ? { withNext: true as const } : {}),
                }
              : {}),
          }),
        );
      } catch (error) {
        // An unconfirmed send names its id in the words: the refusal has no field for it, and a caller that let the id
        // be minted could not otherwise ask about, or avoid repeating, exactly that send.
        const unconfirmed =
          error instanceof SessionSendError && error.failure === 'unconfirmed' && error.sendId !== undefined
            ? ` (send ${error.sendId})`
            : '';
        return err({
          code: refusalCode(error),
          message: `${error instanceof Error ? error.message : String(error)}${unconfirmed}`,
        });
      } finally {
        // A diagnostic never changes a send's answer: a log sink that throws is swallowed.
        try {
          const totalMs = lapSince(kernel.clock, startedMs);
          // Ids and whole milliseconds only, never a message's words. `laneBehind` names what held the ferret's lane when this send arrived.
          if (totalMs >= SLOW_SEND_MS)
            kernel.log.info('send.timing', { ferret, sendId: counted ?? request.sendId ?? '', totalMs, ...laps });
        } catch {
          // Nothing to do: the send has already been answered.
        }
      }
    },
    interrupt: async (ferret, request) => {
      try {
        // As the route refuses it: a plain turn-stop answered `ok` would report an abandon that never happened.
        if (request.toolUseId !== undefined)
          throw new ApiError(
            501,
            `abandoning structured question ${request.toolUseId} is not served: a plain stop cannot tell the question you named from one that appeared afterwards`,
            'question_abandon_unsupported',
          );
        const outcome = await interruptOutcome(
          ferret,
          request.cause,
          request.refuseOverPrompt === true ? { refuseOverPrompt: true } : undefined,
        );
        return ok({ pressed: outcome.pressed });
      } catch (error) {
        return err({ code: refusalCode(error), message: error instanceof Error ? error.message : String(error) });
      }
    },
    sends: async ferret => ({ sends: [...(await records(ferret))] }),
    sendRecord: async (ferret, sendId) => {
      await lookFirst(ferret);
      return sendRecordFor(await ledger.list(ferret), await queue.list(ferret), sendId);
    },
    retrySend: async (ferret, sendId, force) => {
      try {
        const owned = await send.retryOwned?.(ferret, sendId, force === true).catch(sendActRefusal);
        return ok(
          owned ??
            sendRecordView(
              await sendActs.reattempt(ferret, sendId, { by: 'person', force: force === true }).catch(sendActRefusal),
            ),
        );
      } catch (error) {
        return err(actRefusal(error));
      }
    },
    cancelSend: async (ferret, sendId) => {
      try {
        return ok(sendRecordView(await sendActs.cancel(ferret, sendId).catch(sendActRefusal)));
      } catch (error) {
        return err(actRefusal(error));
      }
    },
    enterSend: async (ferret, sendId) => {
      try {
        return ok(sendRecordView(await sendActs.submit(ferret, sendId).catch(sendActRefusal)));
      } catch (error) {
        return err(actRefusal(error));
      }
    },
    resubmitStuck: async (ferret, caller, sendId) => {
      // Only the Warden presses a stuck send's Enter: nobody else is the daemon, and a ferret or the owner has the
      // ordinary send, cancel and Enter above. Checked before a pane is read.
      if (caller.kind !== 'warden')
        return err({ code: 'forbidden', message: "only the Warden re-submits a stuck send of Ferretry's own" });
      try {
        return ok(await sendActs.resubmitStuck(ferret, sendId).catch(sendActRefusal));
      } catch (error) {
        return err(actRefusal(error));
      }
    },
    retractedDraft: async ferret => await sendActs.retractedDraft(ferret).catch(() => undefined),
    deliveryLook: async ferret => await deliverer.look(ferret).catch(() => undefined),
    passiveRead: async (ferret, sendId) => passiveState(await ledger.list(ferret), sendId),
    composer: async (ferret, action, draft) => {
      try {
        const outcome = await sendActs.resolveDraft(ferret, action, draft).catch(sendActRefusal);
        return ok({ action, outcome });
      } catch (error) {
        return err(actRefusal(error));
      }
    },
  };
}

/** The routes of the send path over the same half (`sessionSendRoutes`). */
export function sendRoutes(
  { kernel, send, queue, ledger }: Pick<MailboxParts, 'kernel' | 'send' | 'queue' | 'ledger'>,
  clearer: SentDraftClearer | undefined,
  scriptOf?: ScriptOf,
): readonly MountRoute[] {
  const pager = new SendsPager(ledger);
  const { prepared, sendActs, interruptFerret, mayGo, deliverAttachments, submit, keptSend, records } = send;
  const { sendsStamp, awaitStatus, queueMessages, queueStamp, queueFailure, handoffOf } = send;
  const underWay = new SendsUnderWay();
  /** A change of a queued message. "Not found" is said only when no send of that id is on its way in: then it is looked for once more. */
  const changeQueued = async (id: string, messageId: string, change: () => Promise<QueuedMessage>) => {
    try {
      return await change();
    } catch (error) {
      if (!(error instanceof QueueRefused) || error.refusal !== 'not_found') return queueFailure(error);
      const settled = await underWay.settled(id, messageId, async () => {
        await kernel.clock.sleep(milliseconds(UNDER_WAY_WAIT_MS));
      });
      if (settled === 'still')
        throw new SessionSendError('pending', `message ${messageId} is on its way in; ask again in a moment`);
      return settled === 'none' ? queueFailure(error) : await change().catch(queueFailure);
    }
  };
  return sessionSendRoutes(
    {
      send: async (
        id: string,
        request: UnwiredSend & {
          readonly message: string;
          readonly sendId: string;
          readonly senderSessionId?: string | undefined;
          readonly by?: QueueAuthor | undefined;
        },
      ) =>
        await underWay.during(id, request.sendId, async () => {
          const kept = await keptSend(parseSessionId(id), request.sendId);
          if (kept !== undefined) return kept;
          // Asked before the text is prepared: a refused send runs no `message.before-send` transform.
          mayGo(request);
          const delivered = await deliverAttachments(
            parseSessionId(id),
            request.attachmentIds,
            request.message,
            request.attachmentNames,
          );
          // The names this message gave its files were used once, by the copies written just now and the paths in the text: nothing
          // after the intake (the queue, the send log, a retry) carries them, so the stored lines keep their shape.
          const { attachmentNames: _names, ...unnamed } = request;
          return await submit(parseSessionId(id), {
            ...unnamed,
            message: messageWithAttachments(await prepared(id, request.message), delivered),
          });
        }),
      interrupt: async (id: string, cause?: InterruptCause, by?: 'ferret') =>
        await interruptFerret(id, cause, by === undefined),
      sends: records,
      // The same look a read takes first (a send the pane has settled), then a page cut from the index and the log's end.
      sendsPage: async (id, query) => {
        const ferret = parseSessionId(id);
        await send.lookFirst(ferret);
        return await pager.page(ferret, query);
      },
      sendsStamp,
      sendStatus: async (id, sendId, options) => await awaitStatus(parseSessionId(id), sendId, options),
      queue: queueMessages,
      queueStamp,
      editQueued: async (id, messageId, text) =>
        await changeQueued(id, messageId, async () => await queue.edit(parseSessionId(id), messageId, text)),
      cancelQueued: async (id, messageId) =>
        await changeQueued(id, messageId, async () => await queue.cancel(parseSessionId(id), messageId)),
      retry: async (id, sendId, force) =>
        (await send.retryOwned?.(parseSessionId(id), sendId, force).catch(sendActRefusal)) ??
        sendRecordView(
          await sendActs.reattempt(parseSessionId(id), sendId, { by: 'person', force }).catch(sendActRefusal),
        ),
      cancel: async (id, sendId) =>
        sendRecordView(await sendActs.cancel(parseSessionId(id), sendId).catch(sendActRefusal)),
      submit: async (id, sendId) =>
        sendRecordView(await sendActs.submit(parseSessionId(id), sendId).catch(sendActRefusal)),
      composer: async (id, request) => ({
        action: request.action,
        outcome: await sendActs.resolveDraft(parseSessionId(id), request.action, request.draft).catch(sendActRefusal),
      }),
      handoff: handoffOf,
    },
    clearer,
    scriptOf,
  );
}
