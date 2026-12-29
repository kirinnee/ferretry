import { SessionSendError } from './delivery/mounts/session-send.ts';
import {
  type SendLedger,
  type SendResult,
  type SendTarget,
  type SessionId,
  TERMINAL_SEND_STATUSES,
} from '../../contract/index.ts';
import { carriedNote, isCarriedNote, partOfNote } from '../../contract/index.ts';
import type { SendRecord } from '../../contract/stores.ts';

/** Callers whose words never start a stopped ferret: Agenda, the loops runner, the Board, a monitor's wake, a lead notice and a guest. */
interface QuietCaller {
  readonly agenda?: true | undefined;
  readonly loops?: true | undefined;
  readonly board?: true | undefined;
  readonly monitor?: true | undefined;
  readonly liveLead?: true | undefined;
  readonly guest?: true | undefined;
}

/** The flags besides the quiet ones that say a send is the daemon's, and who it is for. */
interface NamedSender {
  readonly warden?: true | undefined;
  readonly notice?: true | undefined;
}

export const quietCaller = (request: QuietCaller): boolean =>
  request.liveLead === true ||
  request.agenda === true ||
  request.loops === true ||
  request.board === true ||
  request.guest === true ||
  request.monitor === true;

/** What a message that never revives a stopped ferret is called in the sentence that says so. */
export const quietNoun = (request: QuietCaller & NamedSender): string =>
  request.liveLead === true
    ? 'a lead notice'
    : request.guest === true
      ? 'a guest’s message'
      : request.monitor === true
        ? 'a wake'
        : request.loops === true
          ? 'a loops message'
          : request.board === true
            ? 'a Board message'
            : request.agenda === true
              ? 'an Agenda message'
              : request.warden === true
                ? 'a Warden message'
                : request.notice === true
                  ? 'a notice'
                  : 'a message';

/**
 * The remedy a ferret is told when its message reached a stopped ferret (a message never starts one): start it again
 * with its message through `resume` — a lead may for its own helpers — or ask the owner. A stop the owner made holds
 * until the owner starts the ferret, and `resume` says so itself, so the sentence names that too. ONE sentence, so the
 * refusal and the notice a queued message's sender gets say the same thing. The command carries the recipient's ID, not
 * its name: a stopped ferret keeps its callsign only for a window, after which the name may resolve to nothing or to
 * another ferret.
 */
export const agentStoppedRemedy = (id: string, clientName: string): string =>
  `To start it again with your message, run: ${clientName} resume ${id} "<message>" (your own helpers only; ` +
  `if the owner stopped it, only the owner can start it). Otherwise ask the owner.`;

/** The remedy a person is told when their queued message found the ferret stopped: send it again, which starts it. */
const personStoppedRemedy = (id: string, clientName: string): string =>
  `To start it, send your message again, or run: ${clientName} resume ${id}.`;

/**
 * The sentence a message refused at a stopped ferret says. A quiet caller's, the Warden's and a notice's have nobody to
 * tell, so theirs is the plain fact; a ferret is told the remedy for ferrets, a person the one for a person.
 */
export const stoppedRefusal = (request: StoppedAsk, id: string, clientName: string): string => {
  const fact = `the ferret is stopped and ${quietNoun(request)} never revives it, so nothing was typed`;
  if (quietCaller(request) || request.warden === true || request.notice === true) return fact;
  return `${fact}. ${request.senderSessionId === undefined ? personStoppedRemedy(id, clientName) : agentStoppedRemedy(id, clientName)}`;
};

/** Which ferrets to tell that a QUEUED message of theirs was refused: one per message, so every sender of a batch. */
export const stoppedSenders = (
  request: StoppedAsk,
): readonly { readonly sender: string; readonly sendId: string }[] => {
  if (request.queued !== true) return [];
  if (request.parts !== undefined && request.parts.length > 1)
    return request.parts.map(part => ({ sender: part.senderReference, sendId: part.queueId }));
  return request.senderSessionId === undefined ? [] : [{ sender: request.senderSessionId, sendId: request.sendId }];
};

/** What a refused send says of itself (the fields {@link stoppedRefusal} and {@link stoppedSenders} read). */
interface StoppedAsk extends QuietCaller, NamedSender {
  readonly sendId: string;
  readonly queued?: true | undefined;
  readonly senderSessionId?: string | undefined;
  readonly parts?: readonly { readonly senderReference: string; readonly queueId: string }[] | undefined;
}

/** What a send says of who it is for and whether it waited in the queue (the fields {@link mayReviveFor} reads). */
interface ReviveAsk extends QuietCaller, NamedSender {
  readonly origin: { readonly kind: string };
  readonly queued?: true | undefined;
}

/**
 * Whether a message may start a stopped ferret: ONLY the owner's own message of the moment may (a person typing to it).
 * A ferret's, the Warden's, a daemon notice and every quiet caller's never do, and neither does a message that waited
 * in the queue and found the ferret stopped (`foundStopped` says it was already stopped when the send was made, so
 * the owner meant to start it). A stop stays stopped; a late message goes back to its sender.
 */
export const mayReviveFor = (request: ReviveAsk, foundStopped: boolean): boolean =>
  !quietCaller(request) &&
  request.warden !== true &&
  request.notice !== true &&
  request.origin.kind === 'person' &&
  (request.queued !== true || foundStopped);

const WARDEN = 'Warden';

/** The ledger IS the passive inbox: acceptance and its delivery receipt are one durable append, with no harness act. */
export function passiveReceipt(sendId: string, message: string, at: string, feature: string = WARDEN): SendRecord {
  return {
    sendId,
    message,
    acceptedAt: at,
    acceptedTurn: 0,
    path: 'direct',
    passive: true,
    fate: 'delivered',
    fateAt: at,
    senderKind: 'daemon',
    by: { kind: 'ferretry', feature },
  };
}

/**
 * A note for the next message (`delivery: 'with-next'`): kept and nothing more, so what stands on the ferret's screen does not matter. Only one of
 * the known sentences: the app takes nothing else off again, and other words would then stand in the sender's bubble.
 */
export async function keepForNext(
  ledger: Pick<SendLedger, 'accept'>,
  ferret: SessionId,
  sendId: string,
  message: string,
  at: string,
): Promise<SendResult> {
  if (!isCarriedNote(message)) throw new Error('these words are no note that may go with a next message');
  await ledger.accept(ferret, passiveReceipt(sendId, message, at, partOfNote(message)));
  return { ferret, disposition: 'delivered', sendId, fate: 'delivered' };
}

/** A slash or shell command is read by the harness itself: words under it would break it, so what waits goes on waiting. */
export const carriesNotes = (words: string): boolean => !/^\s*[/!]/u.test(words);

/**
 * The lead the passive route may write to, read again INSIDE Ferrets' lifecycle lock: a stop or a mode change while the
 * send waited cannot revive or wake this recipient. Any other send keeps the target it already read.
 */
export async function liveLeadTarget(
  request: QuietCaller,
  first: SendTarget,
  read: () => Promise<SendTarget>,
): Promise<SendTarget> {
  if (request.liveLead !== true) return first;
  const current = await read();
  if (
    TERMINAL_SEND_STATUSES.has(current.status) ||
    current.status === 'login_ended' ||
    current.status === 'starting' ||
    current.mode !== 'auto'
  )
    throw new SessionSendError('refused', 'a lead notice requires a live autonomous ferret; nothing was typed');
  return current;
}

/** What the passive route reads of the pane: it must prove nobody holds it, and presses nothing. */
interface ReadablePane {
  readonly alive?: boolean | undefined;
  readonly dead?: boolean | undefined;
  readonly typing?: boolean | undefined;
  readonly blockingPrompt?: unknown;
  readonly startupParked?: boolean | undefined;
  readonly draft?: string | undefined;
}

/** One passive inbox delivery: the pane is only READ, then one atomic append is both the delivery and its receipt. */
export async function passiveSend(
  ledger: Pick<SendLedger, 'accept'>,
  bound: { observe(): Promise<ReadablePane | undefined> },
  ferret: SessionId,
  sendId: string,
  message: string,
  at: string,
): Promise<SendResult> {
  const pane = await bound.observe();
  if (
    pane === undefined ||
    pane.alive !== true ||
    pane.dead === true ||
    pane.typing === true ||
    pane.blockingPrompt !== undefined ||
    pane.startupParked === true ||
    (pane.draft?.trim() ?? '') !== ''
  )
    throw new SessionSendError('refused', 'the lead surface is held or cannot be proved safe; nothing was typed');
  const accepted = await ledger.accept(ferret, passiveReceipt(sendId, message, at));
  if (accepted.record.passive !== true)
    throw new SessionSendError('refused', 'an earlier nonpassive send is uncertain; use the quiet fallback');
  return { ferret, disposition: 'delivered', sendId, fate: 'delivered' };
}

/** A turn that was withdrawn, cancelled, proven absent (timed out) or never proven to land did not carry what it was offered. */
const carried = (row: SendRecord): boolean =>
  row.fate !== 'withdrawn' && row.fate !== 'cancelled' && row.fate !== 'unaccounted' && row.fate !== 'timed_out';

/**
 * What waits for the next message: the Warden's notices, all of them, and then the newest note of each other part (a switch pressed three times
 * says how it stands now). Every one counts as carried.
 *
 * The pending passive notices, as ONE daemon-authored block that follows the sender's own words. The block is stored on
 * the row apart from `message`, so a Warden notice is never recorded as the sender's own words. Read only by an
 * independently requested send; a row that did not carry them (withdrawn, cancelled, unaccounted) leaves them pending.
 */
export function passiveBlock(rows: readonly SendRecord[], words = ''): { block: string; notices: string[] } {
  if (!carriesNotes(words)) return { block: '', notices: [] };
  const taken = new Set(rows.filter(carried).flatMap(row => row.passiveNotices ?? []));
  const pending = rows.filter(row => row.passive === true && row.fate === 'delivered' && !taken.has(row.sendId));
  const partOf = (row: SendRecord): string =>
    row.by?.kind === 'ferretry' && row.by.feature !== undefined ? row.by.feature : WARDEN;
  const warden = pending.filter(row => partOf(row) === WARDEN);
  const newest = new Map(pending.filter(row => partOf(row) !== WARDEN).map(row => [partOf(row), row.message]));
  return {
    block: [
      warden.length === 0
        ? ''
        : `\n\nPassive Warden notices (recorded earlier; no turn was started for these):\n\n${warden.map(row => row.message).join('\n\n')}`,
      ...[...newest.values()].map(carriedNote),
    ].join(''),
    notices: pending.map(row => row.sendId),
  };
}

/** The fields a row keeps of what it carried: the ids, and the daemon-authored block apart from the sender's words. */
export const carriedFields = (
  carry: { readonly block: string; readonly notices: readonly string[] } | undefined,
): Pick<SendRecord, 'passiveBlock' | 'passiveNotices'> =>
  carry === undefined || carry.notices.length === 0 ? {} : { passiveBlock: carry.block, passiveNotices: carry.notices };

/**
 * Whether the lead has read a passive notice: only a carrying turn that LANDED (`delivered`) counts. An in-flight
 * (`accepted`/`queued`) turn has taken the notice for `passiveBlock` but has not been read yet. `absent`: no such notice.
 */
export function passiveState(rows: readonly SendRecord[], sendId: string): 'read' | 'unread' | 'absent' {
  if (rows.some(row => carried(row) && row.fate === 'delivered' && row.passiveNotices?.includes(sendId) === true))
    return 'read';
  return rows.some(row => row.sendId === sendId && row.passive === true) ? 'unread' : 'absent';
}
