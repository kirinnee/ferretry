import { definePort } from '@ferretry/kernel/contract';
import type { Result } from '@ferretry/std';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type {
  ComposerResult,
  FerretQueue,
  InterruptRequest,
  QueueEditRequest,
  QueuedMessage,
  SendListResponse,
  SendRecord,
  SendRequest,
  SendResult,
} from './wire-send.ts';

/** Why the Mailbox refused (the code is the route's `code`; `status` is its HTTP status). */
export interface MailboxRefusal {
  readonly code: string;
  readonly message: string;
}

/**
 * Who is calling a write: the owner (a part of Ferretry that sends in the owner's name says which, with `feature`: Board, Asks, Lessons,
 * Writing; the owner speaking, Voice included, names none), a ferret (named), or the Warden. Gate stamps the caller of a ROUTE; a caller of
 * THIS port is bound by the kernel instead: the provider binds each consumer from its own manifest id, and `warden` is accepted only from the Warden's plugin (`agenda`, only from Agenda's; `loops`, only from the loops plugin's). Any
 * other consumer naming it is refused `forbidden` before anything is read or typed.
 * `warden` (additive, D2 #19) is Ferretry's own watchdog speaking: its words are typed bare, recorded as the DAEMON's
 * (`senderKind: 'daemon'`, `by` Ferretry's Warden), never as the owner's own message and never as a ferret's:
 * a notice is not kept, retried or counted as the owner's. `delivery: 'live-lead'` is a courtesy checked again inside the
 * recipient's lifecycle lock: live and autonomous, held surfaces refused. It writes a passive inbox receipt in the send
 * ledger in one append: never a harness key, queue or tracker retry. The next independently requested turn carries it.
 * `agenda` is the same for Agenda's turn-end check (its nudge words, built inside Agenda from fixed text): accepted only
 * from the Agenda's plugin, typed bare and recorded as the DAEMON's (`senderKind: 'daemon'`, by Ferretry's Agenda).
 * Its `delivery: 'with-next'` is a note that starts no turn: it is kept in the send ledger like a passive receipt, typed by nobody, and stands
 * under the next message to this ferret, whoever sends it (never a slash or shell command). Of several waiting ones of ONE part (Agenda, Work, Topics, Drawings, Rules, Git accounts) only the newest goes.
 * `loops` is the same for the loops runner (a wake or nudge built inside the loops plugin from fixed text): accepted only
 * from the loops plugin, typed bare and recorded as the DAEMON's (`senderKind: 'daemon'`, by Ferretry's Loops). Like
 * Agenda's words, it never revives a stopped ferret.
 * `terminals` is the terminals plugin's one notice to a ferret ("The owner closed your terminal …", fixed text built inside
 * Terminals): accepted only from the terminals plugin, sent on the daemon-notice path
 * (the failed-send notice's) and recorded as the DAEMON's (`senderKind: 'daemon'`; its chip reads Terminals). Unlike `agenda` and `loops` it does NOT refuse a stopped ferret itself, so it would revive one: the terminals plugin
 * asks only for a live ferret.
 * `git-accounts` is Git accounts' one notice to a ferret that runs (its folder has no account any more, fixed text built inside Git accounts): the same
 * path as Terminals' notice, accepted only from the git-accounts plugin; its chip reads Git accounts. A notice never starts a stopped ferret.
 * Its `delivery: 'with-next'` is the note of a ferret at rest, as Agenda's: it starts no turn. It needs no send id.
 * `board` is the Board's own voice (a reminder, an alert, a notice that a task's pull request went red): accepted only from the board
 * plugin, typed bare and recorded as the DAEMON's (`senderKind: 'daemon'`, by Ferretry's Board). It reads "Board", never "You" (the
 * owner), and like Agenda's and the loops runner's words it NEVER revives a stopped ferret, also when it waited in the queue and the ferret
 * stopped since.
 */
export type MailboxCaller =
  | { readonly kind: 'owner'; readonly feature?: string }
  | { readonly kind: 'ferret'; readonly ferret: FerretId }
  | { readonly kind: 'warden'; readonly delivery?: 'live-lead' }
  | { readonly kind: 'agenda'; readonly delivery?: 'with-next' }
  | { readonly kind: 'loops' }
  | { readonly kind: 'terminals' }
  | { readonly kind: 'git-accounts'; readonly delivery?: 'with-next' }
  | { readonly kind: 'board' };

/**
 * What other plugins and the app ask of the Mailbox (§2.3): every message to a ferret, the queue it waits in, the send
 * ledger that proves it, and the person's composer draft. Conversation's port carries all of it unchanged
 * (`ConversationApi extends MailboxApi`).
 */
export interface MailboxQueueApi {
  queue(ferret: FerretId): Promise<FerretQueue>;
  editQueued(
    ferret: FerretId,
    message: string,
    request: QueueEditRequest,
  ): Promise<Result<QueuedMessage, MailboxRefusal>>;
  cancelQueued(ferret: FerretId, message: string): Promise<Result<QueuedMessage, MailboxRefusal>>;
}

/** What an interrupt did: whether the stop key was really pressed. */
export interface InterruptOutcome {
  readonly pressed: boolean;
}

/** The whole of the Mailbox's API: the queue's half ({@link MailboxQueueApi}) and the send path's. */
export interface MailboxApi extends MailboxQueueApi {
  send(ferret: FerretId, caller: MailboxCaller, request: SendRequest): Promise<Result<SendResult, MailboxRefusal>>;
  /**
   * Presses the harness's stop key, and says whether it WAS pressed: `ok` with `pressed: false` means the harness's own rule
   * withheld the key (an idle pane, an open question, a prompt) and nothing happened. `refuseOverPrompt` is an unattended caller's:
   * nothing is pressed at a pane showing a blocking prompt or a startup wait, read at the moment of the press.
   */
  interrupt(
    ferret: FerretId,
    request: InterruptRequest & { readonly refuseOverPrompt?: true },
  ): Promise<Result<InterruptOutcome, MailboxRefusal>>;
  sends(ferret: FerretId, cursor?: string): Promise<SendListResponse>;
  sendRecord(ferret: FerretId, sendId: string): Promise<SendRecord | undefined>;
  retrySend(ferret: FerretId, sendId: string, force?: boolean): Promise<Result<SendRecord, MailboxRefusal>>;
  /**
   * Cancels a send's leftover typing (the route's `POST …/sends/:sendId/cancel`). The Warden's alone: any other consumer
   * is refused `forbidden` (see {@link MailboxCaller}).
   */
  cancelSend(ferret: FerretId, sendId: string): Promise<Result<SendRecord, MailboxRefusal>>;
  /** One Enter for a send's own text (the route's `…/enter`), with the rules of {@link cancelSend}. */
  enterSend(ferret: FerretId, sendId: string): Promise<Result<SendRecord, MailboxRefusal>>;
  /**
   * Acts on the person's composer draft (the route's `POST …/composer`). The route is person-only and gated by
   * `terminal.use`; a port consumer carries no such call, so the port serves the Warden alone and refuses any other
   * consumer `forbidden`.
   */
  composer(
    ferret: FerretId,
    action: 'submit' | 'clear',
    draft: string,
  ): Promise<Result<ComposerResult, MailboxRefusal>>;
  /**
   * Additive (send path, today's `SessionSendService.resubmitStuck`): the Warden's ONE verified Enter on a send's own text
   * left typed in a ferret's composer. It presses only when the composer holds exactly that send's text at an idle,
   * undialogued pane, and no more than one Enter past the send path's own bound. `submitted` / `holding` say what the
   * Enter did, `absent` that the box is empty (the message is not sitting there), `refused` that nothing was pressed.
   * Only the `warden` caller may ask: any other is refused `forbidden` before a pane is read.
   */
  resubmitStuck?(
    ferret: FerretId,
    caller: MailboxCaller,
    sendId: string,
  ): Promise<Result<'submitted' | 'holding' | 'absent' | 'refused', MailboxRefusal>>;
  /**
   * Additive (send path, &B153): the id of the delivered pointer the harness took back into the ferret's box, when an idle,
   * undialogued pane shows exactly it. Reads the pane and presses nothing; `undefined` when none (or the pane cannot be read).
   */
  retractedDraft?(ferret: FerretId): Promise<string | undefined>;
  /**
   * Additive (&F4744): one look of the delivery queue at a ferret's messages (the deliverer's own `look`): what was handed
   * over is settled, what may go is handed over. It presses nothing the deliverer would not, and never throws: a look
   * that fails answers nothing. The Warden's `inbox_stuck` sweep asks it before it judges a queue.
   */
  deliveryLook?(ferret: FerretId): Promise<void>;
  /**
   * Additive: whether a ferret has read a passive inbox notice (see {@link MailboxCaller}): `read` once a turn that landed
   * carried it, `unread` while none did, `absent` when there is no such notice. A pure read of the send ledger: no pane, no key.
   */
  passiveRead?(ferret: FerretId, sendId: string): Promise<'read' | 'unread' | 'absent'>;
}

/** What the Mailbox serves: its queue and the send path. */
export const MailboxPort = definePort<MailboxApi>('mailbox');
