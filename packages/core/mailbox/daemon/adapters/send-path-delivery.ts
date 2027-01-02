import { AGENT_ORIGIN, type LaunchOrigin, PERSON_ORIGIN } from '@ferretry/core-ferrets/contract';
import type { QueueDelivery, QueueTransport } from '../lib/queue/index.ts';
import { OWNER_FIRST_MS } from '../../contract/index.ts';
import type {
  DeliveryView,
  HandOver,
  InterruptCauseLog,
  OwnDraft,
  QueueAuthor,
  SendResult,
} from '../../contract/index.ts';
import type { SendMessageRequest } from '../lib/delivery/service.ts';
import type { SendTracker } from '../lib/delivery/tracker.ts';
import type { LedgerFate as SendFate } from '../../contract/index.ts';
import type { SendLaunchGate, SendLedger, SendRepository, SendTerminal } from '../../contract/index.ts';
import { type SessionId, tryParseSessionId } from '../../contract/index.ts';
import { NOT_READY_SENTENCES, QuestionPending, UnreadableComposer } from '../../contract/lib/send/harness-seam.ts';
import type { PaneNotReadyReason } from '@ferretry/core-ferrets/contract';
import { SessionSendError } from '../lib/delivery/mounts/session-send.ts';
import { speakerFlagsOf } from '../lib/ferretry-author.ts';

/**
 * One delivery as the typing send takes it: the request the queue's message makes once its turn has come.
 * `queued` says the queue's own entry under `sendId` is the thing being delivered, not an earlier send of that id.
 */
export interface QueuedSend {
  /** Already delivered files, retained as trusted metadata for the send ledger; never copied again here. */
  readonly attachmentIds?: readonly string[];
  readonly sendId: string;
  readonly retryOf?: string | undefined;
  readonly message: string;
  readonly origin: LaunchOrigin;
  readonly queued: true;
  readonly senderSessionId?: string | undefined;
  readonly replyExpected?: boolean | undefined;
  readonly now?: boolean | undefined;
  readonly label?: unknown;
  /** Who the daemon is, when it is the sender: shown as the sender chip, and what decides how a refusal is met. */
  readonly by?: QueueAuthor | undefined;
  readonly warden?: true;
  readonly agenda?: true;
  readonly loops?: true;
  readonly board?: true;
  readonly notice?: true;
  /** The session monitor's wake: a notice that never revives a stopped ferret. */
  readonly monitor?: true;
  /** Two or more ferret messages delivered as one turn. */
  readonly parts?: SendMessageRequest['parts'];
}

/** The typing send and the composer act the queue's transport leans on: today's `typeMessage`, and finishing our own draft. */
export interface QueuedTyping {
  type(id: SessionId, request: QueuedSend): Promise<SendResult>;
  finishOwnDraft(id: SessionId): Promise<OwnDraft>;
  typedUnshown(id: SessionId): boolean;
  /** Whether this send's `now` may press the stop key of this ferret (`cutRights`). */
  mayStop(id: SessionId, request: QueuedSend): Promise<boolean>;
}

/** The sentence a pane that never came to a prompt is refused with, back to the reason it names. */
const NOT_READY_REASONS: ReadonlyMap<string, PaneNotReadyReason> = new Map(
  (Object.entries(NOT_READY_SENTENCES) as [PaneNotReadyReason, string][]).map(([reason, sentence]) => [
    sentence,
    reason,
  ]),
);

/**
 * The queue's deliverer handing a message to the typing send (`typeMessage`), under the message's own id.
 *
 * The send path keeps the session's turn record straight and writes the ledger the read tick is proven from; this class
 * only says what its answer means for the queue. A refusal that typed nothing is a reason to wait (a draft, a screen it
 * could not read, a pane that never came to a prompt, a session still starting) and any other refusal is a failure that
 * a wait would not change. Anything else the send throws is the deliverer's to settle from the ledger, since keys may
 * have gone.
 */
export class SendPathQueueTransport implements QueueTransport {
  constructor(
    private readonly typing: QueuedTyping,
    private readonly ledger: Pick<SendLedger, 'list'>,
    private readonly tracking: Pick<SendTracker, 'check'>,
  ) {}

  async handOver(id: SessionId, delivery: QueueDelivery): Promise<HandOver> {
    try {
      const sent = await this.typing.type(id, typedRequestOf(delivery));
      // Kept open and `untyped` by the send path (the box could not be proven empty): it types the message itself once
      // the screen reads clear, so what the pane proved is nothing yet, and the ledger — keyed by this id — moves it on.
      if (sent.waitReason !== undefined) return { kind: 'unproven' };
      // A send that LEFT the composer into a busy pane with no queue showing it is still only `accepted` on the ledger:
      // only a transcript can say where it went, so no bubble of the delivery is ticked until the ledger proves the ONE
      // submission (`queued` by the pane, `delivered` by the transcript) — and a failure then fails every member.
      const record = (await this.ledger.list(id)).find(entry => entry.sendId === delivery.sendId);
      const left = (record?.path === 'native-inline' || record?.path === 'native-file') && record.fate === 'accepted';
      return left ? { kind: 'unproven' } : { kind: 'landed' };
    } catch (error) {
      return refusalOf(error);
    }
  }

  /**
   * Where a message handed over before now stands, per the send ledger. A `withdrawn` row is the send path taking back a
   * hand-over it refused before any key: nothing was typed, so it says no more than no row does.
   */
  async fate(id: SessionId, messageId: string): Promise<SendFate | undefined> {
    const fate = (await this.ledger.list(id)).find(record => record.sendId === messageId)?.fate;
    return fate === 'withdrawn' ? undefined : fate;
  }

  async neverTyped(id: SessionId, messageId: string): Promise<boolean> {
    return (await this.ledger.list(id)).find(record => record.sendId === messageId)?.untyped === true;
  }

  async clearOwnDraft(id: SessionId): Promise<OwnDraft> {
    return await this.typing.finishOwnDraft(id);
  }

  typedUnshown(id: SessionId): boolean {
    return this.typing.typedUnshown(id);
  }

  async mayStop(id: SessionId, delivery: QueueDelivery): Promise<boolean> {
    return await this.typing.mayStop(id, typedRequestOf(delivery));
  }

  async recheck(id: SessionId): Promise<void> {
    await this.tracking.check(id);
  }
}

/** What an error of the typing send means for a message handed over; one nobody can classify is rethrown. */
function refusalOf(error: unknown): HandOver {
  if (!(error instanceof SessionSendError)) throw error;
  switch (error.failure) {
    case 'unconfirmed':
      return { kind: 'unproven' };
    case 'pending':
      return { kind: 'refused', reason: 'launching' };
    case 'refused': {
      if (error.draft !== undefined) return { kind: 'refused', reason: 'draft' };
      if (error instanceof UnreadableComposer) return { kind: 'refused', reason: 'unreadable' };
      // A question that opened after the queue's look: the message waits for its answer, as one seen in the look does.
      if (error instanceof QuestionPending) return { kind: 'refused', reason: 'question' };
      const why = NOT_READY_REASONS.get(error.message);
      if (why !== undefined) return { kind: 'refused', reason: why === 'exited' ? 'stopped' : why, untilPrompt: true };
      return { kind: 'failed', failure: error.message };
    }
    default:
      throw error;
  }
}

/** Who a revive this delivery causes is FOR: a person's own words, a ferret's, or Ferretry's. */
function originOf(delivery: QueueDelivery): LaunchOrigin {
  const [first] = delivery.members;
  // A turn that holds the owner's words is the owner's, whoever's message leads it.
  if (delivery.members.some(member => member.sender === 'human')) return PERSON_ORIGIN;
  const from = first?.sender === 'agent' && first.from !== undefined ? tryParseSessionId(first.from) : undefined;
  return from === undefined ? AGENT_ORIGIN : { kind: 'agent', ferret: from };
}

/** The name a turn of several messages is recorded under when one of them is a person's (it is no one person's words). */
const SEVERAL_MESSAGES = 'Several';

/** The typing send's request for one delivery: the send path's request, plus who it is for and what the daemon is. */
export function typedRequestOf(delivery: QueueDelivery): QueuedSend {
  const { senderReference, origin: _daemon, ...rest } = requestOf(delivery);
  const [first] = delivery.members;
  const feature = first?.sender === 'daemon' ? first.by?.feature : undefined;
  return {
    ...rest,
    queued: true,
    origin: originOf(delivery),
    ...(senderReference === undefined || senderReference === '' ? {} : { senderSessionId: senderReference }),
    ...(first?.sender === 'daemon'
      ? {
          ...(first.by === undefined ? {} : { by: first.by }),
          ...speakerFlagsOf(first.by),
          ...(feature === 'Monitor' ? { monitor: true as const } : {}),
        }
      : // Several messages in ONE turn, one of them a person's: the ledger row holds the whole turn, and nothing in it says which
        // sentence is whose (a ferret's, Board's or Asks' words can stand behind the owner's), so it is never the owner's own words.
        // Each message keeps its own author in the queue, which is where the owner's part is read from.
        delivery.members.length > 1 && delivery.members.some(member => member.sender === 'human')
        ? { by: { kind: 'owner' as const, feature: SEVERAL_MESSAGES } }
        : first?.sender === 'human' && first.by?.kind === 'owner' && first.by.feature !== undefined
          ? { by: first.by }
          : {}),
  };
}

/** The send path's request for one delivery: a message as it is, or several folded into one turn. */
export function requestOf(delivery: QueueDelivery): Omit<SendMessageRequest, 'id'> {
  const { sendId, members } = delivery;
  const [first] = members;
  if (first === undefined) throw new Error('a delivery carries at least one message');
  if (members.length === 1)
    return {
      sendId,
      ...(first.retryOf === undefined ? {} : { retryOf: first.retryOf }),
      message: first.text,
      ...(first.attachmentIds.length === 0 ? {} : { attachmentIds: first.attachmentIds }),
      ...(first.replyExpected === true ? { replyExpected: true } : {}),
      // An interrupt is the send path's own stop-then-type, done when this message's turn has come.
      ...(first.interrupt === true ? { now: true } : {}),
      ...(first.label === undefined ? {} : { label: first.label }),
      ...(first.sender === 'agent' && first.from !== undefined ? { senderReference: first.from } : {}),
      ...(first.sender === 'daemon' ? { origin: 'daemon' as const } : {}),
    };
  // The owner's own message is a part too (`senderReference` empty: no sender, no banner), so a burst that includes it is
  // ONE turn in the order the messages arrived. A daemon notice never rides in one (the queue's plan leaves it out).
  const parts = members.flatMap(member =>
    member.from === undefined && member.sender !== 'human'
      ? []
      : [
          {
            queueId: member.id,
            senderReference: member.sender === 'human' ? '' : (member.from as string),
            text: member.text,
            replyExpected: member.replyExpected === true,
            ...(member.interrupt === true ? { interrupt: true as const } : {}),
            ...(member.label === undefined ? {} : { label: member.label }),
          },
        ],
  );
  const attachmentIds = [...new Set(members.flatMap(member => member.attachmentIds))];
  return {
    sendId,
    message: members.map(member => member.text).join('\n\n'),
    parts,
    // Any member parked its sender on an answer: the ledger row says so.
    ...(members.some(member => member.replyExpected === true) ? { replyExpected: true } : {}),
    ...(members.some(member => member.interrupt === true) ? { now: true } : {}),
    // A turn that holds the owner's words names NO ferret as its sender: a ferret's channel must never carry them, and the
    // parts say who said what. An all-ferret turn is its first ferret's.
    senderReference: members.some(member => member.sender === 'human') ? '' : (parts[0]?.senderReference ?? ''),
    ...(attachmentIds.length === 0 ? {} : { attachmentIds }),
  };
}

/** The session as the deliverer reads it before typing: its record, a fresh look at its pane, its launch. */
export class SendPathDeliveryView {
  constructor(
    private readonly repository: Pick<SendRepository, 'read'>,
    private readonly terminal: Pick<SendTerminal, 'observe' | 'sendsNow' | 'queueGate'>,
    private readonly gate: Pick<SendLaunchGate, 'launching'>,
    private readonly stops?: Pick<InterruptCauseLog, 'ownerStoppedAt'>,
  ) {}

  async view(id: SessionId): Promise<DeliveryView> {
    const target = await this.repository.read(id);
    if (target === undefined) throw new Error(`session ${id} has no record to deliver to`);
    const pane = await this.terminal.observe(id);
    // Asked only of a pane that is at work (an idle prompt is a plain submit whatever the harness); a seam that cannot say is no.
    const sendsNow = pane.activeWork ? await this.terminal.sendsNow?.(id).catch(() => false) : false;
    // The screen AND the harness's own log must agree: words on a resting screen can look like work, and a log a crash cut off can.
    const gate = await this.terminal.queueGate?.(id).catch(() => undefined);
    const own =
      gate === 'after-turn' && pane.activeWork
        ? { waitsForTurn: true as const }
        : gate === 'shut' && !pane.activeWork
          ? { queueShut: true as const }
          : {};
    // Only where messages wait for the turn: any other harness takes the owner's words into a running turn, whoever began it.
    const ownerStoppedAt = gate === undefined ? undefined : this.stops?.ownerStoppedAt(id);
    // A ferret still STARTING has no pane yet (its start may even be waiting in the start line), so a message sent to it
    // is held until it can take it: typed now it would be refused as "no live agent to type into" and fail for good.
    // Only a start THIS process makes is waited for: a `starting` record a restart left behind is never finished by anyone.
    const launching = target.startingHere === true || this.gate.launching(id);
    return {
      target,
      pane,
      launching,
      ...(sendsNow === true ? { sendsNow: true } : {}),
      ...own,
      ...(ownerStoppedAt === undefined ? {} : { ownerFirstUntil: ownerStoppedAt + OWNER_FIRST_MS }),
    };
  }
}
