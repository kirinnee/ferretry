// THE DURABLE QUEUE, BROWSER SIDE.
//
// A message to a ferret is written to the ferret's queue before anything is typed (docs/message-delivery.md,
// "The durable queue"). The queue owns the first ticks — ✓ queued, then typing — and the send ledger owns the
// rest once the message is handed over, under the SAME id. This module reads the queue and JOINS it to the
// ledger rows, so one message is one bubble for its whole life.

import { DaemonCallError } from '@ferretry/app';
import type { UploadedFile } from '../chat/own-message-files.ts';
import { z } from 'zod';
import { heldRead, type PluginClient } from '@ferretry/kernel/manifest';
import { FerretQueueSchema, type QueuedMessage, QueueEditRequestSchema } from '@ferretry/core-mailbox/contract';
import { readVoiceMessage } from '../../contract/voice-markers.ts';
import type { LedgerSendRecord } from '../chat/send-ledger.ts';
import { isSessionEndedTimeout } from '../chat/send-ledger.ts';
import { messageText } from '../composer/seam.ts';
import { markTakenBack } from './taken-back.ts';
import {
  type OutboxEntry,
  type OutboxFile,
  type OutboxPhase,
  type OutboxReach,
  type SendOutbox,
  WAITING_REASON,
} from '../composer/send-outbox.ts';

/**
 * A queue message as the page holds it: the daemon's answer, plus — only while it waits for a ferret that is still starting —
 * the start line's own sentence for why (`GET /v1/ferrets/:ferretId/start-wait`, asked once per read). The answer itself is never
 * changed: an older daemon says nothing more, and the words stay "still starting".
 */
export type QueuedForPage = QueuedMessage & { readonly startWait?: string };

const StartWaitSchema = z.object({ note: z.string().min(1).max(300) });

/** The start line's sentence for a ferret, or `undefined` for nothing waiting, an older daemon (404), a refusal or any shape nobody knows. */
const readStartWait = async (client: Pick<PluginClient, 'call'>, ferretId: string): Promise<string | undefined> => {
  try {
    const parsed = StartWaitSchema.safeParse(
      await client.call('GET /v1/ferrets/:ferretId/start-wait', { params: { ferretId } }),
    );
    return parsed.success ? parsed.data.note : undefined;
  } catch {
    return undefined;
  }
};

/** The half's client, as far as the queue uses it. */
type QueueClient = Pick<PluginClient, 'call' | 'conditional'>;

interface QueueSender {
  readonly kind: 'owner' | 'ferret' | 'ferretry';
  readonly name?: string;
  readonly feature?: string;
  readonly sections?: readonly string[];
}

const senderOf = (message: QueuedMessage): QueueSender | undefined => {
  const by = (message as { readonly by?: QueueSender }).by;
  return by !== undefined && (by.kind === 'owner' || by.kind === 'ferret' || by.kind === 'ferretry') ? by : undefined;
};

/** What the queue says about one message — the part of a `QueuedMessage` a bubble draws. */
export interface QueueView {
  readonly state: QueuedMessage['state'];
  readonly stateAt: string;
  readonly revision: number;
  readonly waitReason?: NonNullable<QueuedMessage['waitReason']>;
  /** Beside `launching`: the start line's own reason the ferret has not started, when it said one. */
  readonly startWait?: string;
  readonly failure?: string;
  /** Who sent it, when the daemon says (`QueuedMessage.by`). */
  readonly by?: QueueSender;
  /**
   * The id of the send this message travelled inside, when the daemon combined it with others into ONE
   * turn: the oldest member's. Only set on a message that is NOT that send itself.
   */
  readonly deliveredAs?: string;
  /**
   * When the person SAID this spoken line (the queue's `enqueuedAt`, which never changes), set only on their own spoken words
   * that still wait. A line tried again is accepted again, so the ledger's time moves; lines that wait are sorted by this one.
   */
  readonly saidAt?: string;
}

/** Which page of the queue a read asks for: none is the daemon's window (the newest page and every open message). */
export interface QueuePageRequest {
  /** The cursor a previous page named, to read the next older page. */
  readonly before?: string;
  readonly limit?: number;
}

/** One page of a ferret's queue, oldest first, and where the older history starts (`null`: nothing older). */
export interface QueuePageRead {
  readonly messages: readonly QueuedMessage[];
  readonly nextCursor: string | null;
}

const pageQuery = (request: QueuePageRequest): Record<string, string> => ({
  ...(request.before === undefined ? {} : { before: request.before }),
  ...(request.limit === undefined ? {} : { limit: String(request.limit) }),
});

const statusOf = (reason: unknown): number | undefined =>
  reason instanceof DaemonCallError ? reason.status : undefined;

/** One page of a ferret's queue, parsed with the contract's schema: `GET /v1/ferrets/:ferretId/queue`. */
export const readFerretQueuePage = async (
  client: QueueClient,
  ferretId: string,
  request: QueuePageRequest = {},
): Promise<QueuePageRead> => {
  // Through the held-read memory: a queue nobody touched is a bodyless `304` and the page already held.
  const page = FerretQueueSchema.parse(
    (
      await heldRead(client, 'GET /v1/ferrets/:ferretId/queue', {
        params: { ferretId },
        query: pageQuery(request),
      })
    ).body,
  );
  // One extra read, only while a message waits for a ferret that is still starting; a failed one leaves today's words.
  const launching = page.messages.some(message => message.state === 'queued' && message.waitReason === 'launching');
  const startWait = launching ? await readStartWait(client, ferretId) : undefined;
  const messages: readonly QueuedForPage[] =
    startWait === undefined
      ? page.messages
      : page.messages.map(message =>
          message.state === 'queued' && message.waitReason === 'launching' ? { ...message, startWait } : message,
        );
  return { messages, nextCursor: page.nextCursor ?? null };
};

/**
 * The queue the chat joins to its ledger rows: the daemon's window (the newest page and every open message),
 * which is the same window the ledger read answers. A bubble whose queue row falls outside it is drawn from
 * its ledger row alone.
 */
export const readFerretQueue = async (client: QueueClient, ferretId: string): Promise<readonly QueuedMessage[]> =>
  (await readFerretQueuePage(client, ferretId)).messages;

/** The queue message states that mean the agent has the message. */
const isQueueArrived = (state: QueuedMessage['state']): boolean => state === 'delivered' || state === 'read';
const isQueueWaiting = (state: QueuedMessage['state']): boolean => state === 'queued' || state === 'typing';

const viewOf = (message: QueuedForPage): QueueView => ({
  state: message.state,
  stateAt: message.stateAt,
  revision: message.revision,
  ...(message.waitReason === undefined ? {} : { waitReason: message.waitReason }),
  ...(message.startWait === undefined ? {} : { startWait: message.startWait }),
  ...(message.failure === undefined ? {} : { failure: message.failure }),
  ...(senderOf(message) === undefined ? {} : { by: senderOf(message) }),
  ...(message.deliveredAs === undefined || message.deliveredAs === message.id
    ? {}
    : { deliveredAs: message.deliveredAs }),
});

/** The ledger fate a queue state stands for, so placement and the actions treat a queue-only row like a ledger one. */
const fateOf = (state: QueuedMessage['state']): LedgerSendRecord['fate'] => {
  switch (state) {
    case 'delivered':
    case 'read':
      return 'delivered';
    case 'cancelled':
      return 'cancelled';
    case 'failed':
      return 'timed_out';
    case 'unconfirmed':
      return 'unaccounted';
    default:
      return 'accepted';
  }
};

const synthesize = (message: QueuedMessage): LedgerSendRecord => ({
  sendId: message.id,
  acceptedAt: message.enqueuedAt,
  message: message.text,
  attachmentIds: message.attachmentIds,
  fate: fateOf(message.state),
  senderKind: message.sender,
  ...(message.from === undefined ? {} : { from: message.from }),
  ...(message.fromName === undefined ? {} : { fromName: message.fromName }),
  ...(message.replyExpected === true ? { replyExpected: true as const } : {}),
  ...(message.state === 'queued' || message.state === 'typing' ? {} : { fateAt: message.stateAt }),
  queue: viewOf(message),
});

/** The row's fate once the queue has had its say. Delivered wins from either side; a person's own ledger cancel stays. */
const joinedFate = (row: LedgerSendRecord, state: QueuedMessage['state']): LedgerSendRecord['fate'] => {
  if (row.fate === 'delivered' || isQueueArrived(state)) return 'delivered';
  if (row.fate === 'cancelled') return 'cancelled';
  if (state === 'cancelled') return 'cancelled';
  // Failed in the queue means nothing PROVED the message arrived — not that it didn't. Only a ledger that
  // proved it absent (or no ledger row at all, in `synthesize`) is red; anything else may have landed.
  if (state === 'failed') return row.fate === 'timed_out' ? 'timed_out' : 'unaccounted';
  // Typed, and nothing proves it arrived, though it may have: never "sending" again, never red.
  if (state === 'unconfirmed') return 'unaccounted';
  return row.fate === 'timed_out' || row.fate === 'unaccounted' ? 'accepted' : row.fate;
};

/** The owner's own message: typed, spoken, or an answer on an item; no ferret and nothing of Ferretry behind it. */
const isOwners = (message: QueuedMessage): boolean =>
  message.sender === 'human' &&
  message.from === undefined &&
  message.fromName === undefined &&
  (message.by === undefined || message.by.kind === 'owner');

/** The person's own spoken words: the owner's message with the voice markers on it. */
const isOwnSpoken = (message: QueuedMessage): boolean => isOwners(message) && readVoiceMessage(message.text) !== null;

/**
 * The ledger row as the queue's word leaves it. A tombstone ("nothing was typed": the ferret was busy, so the typing was
 * refused) on a message of the person's, while the queue still holds the same message as waiting or has delivered it, is
 * not a take-back: the queue goes on with it. Without this the tombstone kept its flag, the queue message counted as seen,
 * and the fold dropped the row, so the person's words stood nowhere, not even on the device that sent them. A message this device just took back never revives, and
 * a queue that cancelled the message keeps the tombstone (one it gave up: {@link givenBack}).
 */
const revived = (row: LedgerSendRecord, message: QueuedMessage, takenBack: ReadonlySet<string>): LedgerSendRecord => {
  if (row.withdrawn !== true || !isOwners(message) || takenBack.has(row.sendId)) return row;
  const live = message.state === 'queued' || message.state === 'typing' || isQueueArrived(message.state);
  if (!live) return row;
  const { withdrawn: _withdrawn, ...open } = row;
  return { ...open, fate: 'accepted' };
};

/**
 * The owner's own message whose row was taken back (nothing was typed) and that the queue then gave up on, a Stop for one: it was
 * never sent, and its words stand nowhere else. Left a tombstone, the chat would draw it nowhere. One this device just took back stays away.
 */
const givenBack = (row: LedgerSendRecord, message: QueuedMessage, takenBack: ReadonlySet<string>): LedgerSendRecord => {
  const by = senderOf(message);
  const owners = message.sender === 'human' && (by === undefined || (by.kind === 'owner' && by.feature === undefined));
  if (row.withdrawn !== true || message.state !== 'failed' || !owners || takenBack.has(row.sendId)) return row;
  const { withdrawn: _withdrawn, ...open } = row;
  return { ...open, fate: 'timed_out', fateAt: message.stateAt };
};

/** What an answer on an item is sent as: the owner's words, by Asks. */
const ANSWERS = 'Asks';

/** Asks sends an answer of which nothing was typed again under the next id: `<id>~2`, then `<id>~3`. */
const nextTryOf = (sendId: string): string => {
  const tried = /~([1-9][0-9]*)$/u.exec(sendId);
  return tried === null ? `${sendId}~2` : `${sendId.slice(0, tried.index)}~${Number(tried[1]) + 1}`;
};

/**
 * An answer the queue let go of with NOTHING typed (its row taken back, never made, or ended with its ferret) is not lost and not failed: it waits, and
 * is sent again by itself. It stands with its own words. `undefined`: any other message, one that was typed, and one this device took back.
 */
const answerThatWaits = (
  row: LedgerSendRecord | undefined,
  message: QueuedMessage,
  takenBack: ReadonlySet<string>,
  ferretStopped: boolean,
): LedgerSendRecord | undefined => {
  if (message.state !== 'failed' || !isOwners(message) || senderOf(message)?.feature !== ANSWERS) return undefined;
  if (takenBack.has(message.id)) return undefined;
  if (row !== undefined && row.withdrawn !== true && !isSessionEndedTimeout(row)) return undefined;
  return { ...synthesize(message), answerWaits: ferretStopped ? 'stopped' : 'again' };
};

/** The time of the oldest ENDED message the page of the queue holds: an ended one from before it has left the page by its age. */
const endedSince = (queue: readonly QueuedMessage[]): number =>
  Math.min(
    ...queue
      .filter(message => !isQueueWaiting(message.state) && message.state !== 'unconfirmed')
      .map(message => Date.parse(message.enqueuedAt)),
  );

/**
 * The rows without an answer whose next try stands for it, so it is never there twice. The machine gives an answer that ended with its ferret for good
 * (its ledger row counts as open), but its message and its next try only among the newest of the queue: one that is older than all of those was tried
 * again long ago. Only its age proves that: a queue read a moment before the ledger does not hold an answer that really waits either.
 */
const withoutTriedAgain = (
  rows: readonly LedgerSendRecord[],
  queue: readonly QueuedMessage[],
): readonly LedgerSendRecord[] => {
  const ids = new Set(rows.map(row => row.sendId));
  const triedAgain = (row: LedgerSendRecord): boolean => {
    if (row.answerWaits !== undefined) return ids.has(nextTryOf(row.sendId));
    if (!isSessionEndedTimeout(row) || row.queue !== undefined || row.by?.feature !== ANSWERS) return false;
    const since = endedSince(queue);
    return Number.isFinite(since) && Date.parse(row.acceptedAt) < since;
  };
  return rows.some(triedAgain) ? rows.filter(row => !triedAgain(row)) : rows;
};

/** The id an answer was first sent under, whichever try this is. */
const firstTryOf = (sendId: string): string => sendId.replace(/~[1-9][0-9]*$/u, '');

/**
 * AN ANSWER THAT WAITS STANDS WHERE THE OWNER GAVE IT. Each try of it is a new message with a time of its own, and the tries of several answers come at
 * different moments: placed by those, the bubbles changed places for as long as their ferret took nothing. One that arrived stands where it arrived.
 */
const atFirstTry = (
  rows: readonly LedgerSendRecord[],
  queue: readonly QueuedMessage[],
): readonly LedgerSendRecord[] => {
  const given = new Map<string, string>();
  for (const { id, enqueuedAt } of queue) {
    const first = firstTryOf(id);
    const known = given.get(first);
    if (known === undefined || Date.parse(enqueuedAt) < Date.parse(known)) given.set(first, enqueuedAt);
  }
  return rows.map(row => {
    const waits = row.answerWaits !== undefined || (row.queue !== undefined && isQueueWaiting(row.queue.state));
    const at = waits && row.queue?.by?.feature === ANSWERS ? given.get(firstTryOf(row.sendId)) : undefined;
    return at === undefined || at === row.acceptedAt ? row : { ...row, acceptedAt: at };
  });
};

/** Takes the pieces of a ledger row that contradict "the agent has it" off a row that arrived. */
const joinedRow = (
  held: LedgerSendRecord,
  message: QueuedMessage,
  takenBack: ReadonlySet<string>,
): LedgerSendRecord => {
  const live = givenBack(revived(held, message, takenBack), message, takenBack);
  // The ledger's row is made anew at every try of typing, so its time moves; a typed message that waits stands at the time it was sent.
  const row =
    isQueueWaiting(message.state) && isOwners(message) && !isOwnSpoken(message)
      ? { ...live, acceptedAt: message.enqueuedAt }
      : live;
  const view: QueueView = {
    ...viewOf(message),
    ...(isOwnSpoken(message) && (isQueueWaiting(message.state) || isQueueArrived(message.state))
      ? { saidAt: message.enqueuedAt }
      : {}),
  };
  const fate = joinedFate(row, message.state);
  if (fate === 'delivered') {
    const { unread: _unread, held: _held, typedNotSent: _typed, retryable: _retryable, ...rest } = row;
    return {
      ...rest,
      fate,
      fateAt: row.fate === 'delivered' ? (row.fateAt ?? view.stateAt) : view.stateAt,
      queue: view,
    };
  }
  // NEVER SENT, OR STILL WAITING, and the row is a TURN OF SEVERAL (it names another part of Ferretry than the message does): the queue
  // gives each of them back alone, so each stands with its own words, files and author. The row's text is the whole turn, other people's words too.
  if (
    (fate === 'timed_out' || (isQueueWaiting(message.state) && row.withdrawn !== true)) &&
    row.by?.feature !== undefined &&
    row.by.feature !== view.by?.feature
  )
    return {
      ...synthesize(message),
      queue: view,
      fate,
      ...(row.unaccountedReason === undefined ? {} : { unaccountedReason: row.unaccountedReason }),
    };
  if (fate === row.fate) return { ...row, queue: view };
  return { ...row, fate, fateAt: view.stateAt, queue: view };
};

/**
 * Joins the queue to the ledger by id.
 *
 *   * A ledger row whose id is a queue message wears the queue's view. A queue state of delivered or read
 *     WINS over any ledger fate (the owner's "not delivered" bug: the agent had it); a ledger that is
 *     already `delivered` is ahead of a queue that has not caught up and wins over queued/typing/
 *     cancelled/failed. Otherwise the ledger's own fate stands.
 *   * A queue message with no ledger row yet — waiting for a draft, a question, its turn — becomes a row of
 *     its own, so it is a bubble in the right place the moment it is accepted.
 *   * SEVERAL MESSAGES DELIVERED AS ONE TURN have ONE ledger row, under the oldest member's id, whose
 *     message is the combined text. Only that member joins it; every other member (`deliveredAs`) keeps the
 *     row it already has from the queue — its own words, its own ticks, its own sender — so no message is
 *     swallowed by the combined text and none is drawn twice. The combined row is read as its first
 *     message (`peerFrom`), which is the lead member's own text; where the rest sit in the conversation is
 *     `placeLedgerRows`'s business.
 *
 * Pure and total: the same two lists always give the same rows, and an empty queue returns the ledger as is.
 */
export const joinQueue = (
  records: readonly LedgerSendRecord[],
  queue: readonly QueuedMessage[],
  takenBack: ReadonlySet<string> = new Set(),
  /** The ferret is stopped: an answer that waits goes in when it runs again. */
  ferretStopped = false,
): readonly LedgerSendRecord[] => {
  if (queue.length === 0) return records;
  const byId = new Map(queue.map(message => [message.id, message] as const));
  const seen = new Set<string>();
  const joined = records.map((row): LedgerSendRecord => {
    const message = byId.get(row.sendId);
    if (message === undefined) return row;
    seen.add(row.sendId);
    return answerThatWaits(row, message, takenBack, ferretStopped) ?? joinedRow(row, message, takenBack);
  });
  for (const message of queue)
    if (!seen.has(message.id))
      joined.push(answerThatWaits(undefined, message, takenBack, ferretStopped) ?? synthesize(message));
  return withoutTriedAgain(atFirstTry(joined, queue), queue);
};

/**
 * What a row's queue state is once the ledger has had its say: a delivered ledger fate means the agent has
 * it, whatever the queue has caught up to. `undefined` for a row the queue never saw.
 */
export const effectiveQueueState = (record: LedgerSendRecord): QueuedMessage['state'] | undefined => {
  const state = record.queue?.state;
  if (state === undefined) return undefined;
  if (record.fate === 'delivered' && !isQueueArrived(state)) return 'delivered';
  return state;
};

/** Words for why a queued message has not gone yet, in a person's terms. */
export const WAIT_REASON_COPY: Readonly<Record<NonNullable<QueuedMessage['waitReason']>, string>> = {
  launching: 'it is still starting',
  busy: 'the ferret is busy',
  question: 'a question is open',
  dialog: 'a dialog is on its screen',
  draft: 'its box holds a draft',
  unreadable: 'its screen can’t be read',
  stopped: 'it is not running',
  compacting: 'the ferret is compacting its context',
  typing: 'a person is typing in its terminal',
};

type QueueEdit = (record: { readonly sendId: string }, text: string) => Promise<boolean>;
type QueueCancel = (record: { readonly sendId: string }) => Promise<boolean>;

/** What the app can do to a queued message. Reached through a React context, never through page props. */
export interface QueueActions {
  readonly edit: QueueEdit;
  readonly cancel: QueueCancel;
  /** The person's "Send again" on a message this device keeps as refused; `false` when it was refused once more. */
  readonly sendAgain?: (record: Pick<LedgerSendRecord, 'sendId'>) => Promise<boolean>;
  /** Puts words the person wrote in an editor that can not be saved any more back into this chat's message box. */
  readonly wordsBack?: (words: string) => void;
  /**
   * Called while a queued message's menu or editor is open, so the chat reads the queue on every poll tick for as long
   * as it is (a bare tick does not); returns the release. Absent: nothing to tell.
   */
  readonly watch?: () => () => void;
}

/** The sentence for a refused edit or cancel: 409 once typed, 404 for a message it does not know. */
export class QueueActionError extends Error {
  override readonly name = 'QueueActionError';
  constructor(
    message: string,
    readonly kind: 'typed' | 'unknown' | 'other',
  ) {
    super(message);
  }
}

const TYPED_COPY = 'It was just typed into the agent, so it can no longer be changed or taken back.';
const UNKNOWN_COPY = 'The queue no longer has this message.';
const DELETED_COPY = 'This ferret was deleted, so nothing goes to it any more.';
const TAKEN_BACK_COPY = 'It was taken back already, here or on another device.';
/**
 * The longest the computer is asked about one message. While it is asked the message does not leave and the ones behind it
 * wait, so a computer that is silent must not hold them. Long enough for a person to unlock the computer.
 */
export const ASK_LIMIT_MS = 30_000;
/** The longest a refused edit waits for the look at what the ferret got; the person is waiting for "Saved" or the reason. */
export const LOOK_LIMIT_MS = 5_000;
/** A send that got no answer, and a machine that cannot be asked now: neither "changed" nor "taken back" would be true. */
const NOT_ASKED_COPY =
  'The computer may already have this message, and it does not answer right now. Try again when it does.';

const refused = (reason: unknown): never => {
  const status = statusOf(reason);
  if (status === 409) throw new QueueActionError(TYPED_COPY, 'typed');
  if (status === 404 || status === 410) throw new QueueActionError(UNKNOWN_COPY, 'unknown');
  throw reason;
};

/**
 * Edit and cancel for one ferret, then a refresh so the bubble moves at once. A refusal (409 typed, 404
 * unknown, 410 the ferret was deleted) still refreshes — the row is stale — and reaches the caller as a {@link QueueActionError}.
 */
export const queueActions = (
  client: QueueClient | null,
  ferretId: string,
  refresh: () => void,
  outbox?: Pick<SendOutbox, 'edit' | 'cancel'> & Partial<Pick<SendOutbox, 'sendAgain'>>,
  watch?: () => () => void,
): QueueActions => {
  type Change = { readonly route: 'PATCH'; readonly text: string } | { readonly route: 'DELETE' };
  const change = async (asked: QueueClient, id: string, what: Change, signal?: AbortSignal): Promise<void> => {
    const params = { ferretId, messageId: id };
    const more = signal === undefined ? {} : { signal };
    if (what.route === 'PATCH')
      await asked.call('PATCH /v1/ferrets/:ferretId/queue/:messageId', {
        params,
        body: QueueEditRequestSchema.parse({ text: what.text }),
        ...more,
      });
    else await asked.call('DELETE /v1/ferrets/:ferretId/queue/:messageId', { params, ...more });
  };
  /** An answer that is neither "typed" nor "not found": nothing was changed, in the computer's own words when it gave some. */
  const unanswered = (reason: unknown): never => {
    const status = statusOf(reason);
    if (status === 410) throw new QueueActionError(DELETED_COPY, 'unknown');
    if (status !== undefined && status >= 400 && status < 500 && status !== 408) throw reason;
    throw new QueueActionError(NOT_ASKED_COPY, 'other');
  };
  /**
   * The same change on a message whose send got no answer. The queue's 404 alone does not say it never came: a message typed
   * at once was never in the queue. So the send's own record is read too: `never` is no record, or one that says nothing was
   * typed.
   */
  const asked = async (from: QueueClient, id: string, what: Change, signal: AbortSignal): Promise<OutboxReach> => {
    try {
      await change(from, id, what, signal);
      return 'changed';
    } catch (reason) {
      const status = statusOf(reason);
      if (status === 409) return 'has';
      // Taking back what was for a deleted ferret is done: nothing of it goes anywhere.
      if (status === 410 && what.route === 'DELETE') return 'changed';
      if (status !== 404) return unanswered(reason);
    }
    let record: { readonly withdrawn?: unknown; readonly fate?: unknown } | null;
    try {
      record = (await from.call('GET /v1/ferrets/:ferretId/sends/:sendId', {
        params: { ferretId, sendId: id },
        signal,
      })) as typeof record;
    } catch (reason) {
      return statusOf(reason) === 404 ? 'never' : unanswered(reason);
    }
    if (record?.withdrawn === true) return 'never';
    if (record?.fate !== 'cancelled') return 'has';
    if (what.route === 'DELETE') return 'changed';
    throw new QueueActionError(TAKEN_BACK_COPY, 'unknown');
  };
  const reach = async (id: string, what: Change): Promise<OutboxReach> => {
    if (client === null) throw new QueueActionError(NOT_ASKED_COPY, 'other');
    const limit = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const over = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new QueueActionError(NOT_ASKED_COPY, 'other'));
        limit.abort();
      }, ASK_LIMIT_MS);
    });
    try {
      return await Promise.race([asked(client, id, what, limit.signal), over]);
    } finally {
      clearTimeout(timer);
    }
  };
  /**
   * "Too late", from a computer that does not look itself whether it made this very edit before (an older one; the answer to that Save
   * was lost): the words the ferret got are read, and the same words mean that the edit was made. No answer in time says nothing.
   */
  const madeBefore = async (id: string, text: string): Promise<boolean> => {
    if (client === null) return false;
    const limit = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const over = new Promise<null>(resolve => {
      timer = setTimeout(() => {
        resolve(null);
        limit.abort();
      }, LOOK_LIMIT_MS);
    });
    try {
      const look = client.call('GET /v1/ferrets/:ferretId/sends/:sendId', {
        params: { ferretId, sendId: id },
        signal: limit.signal,
      });
      const record = (await Promise.race([look, over])) as {
        readonly message?: unknown;
        readonly fate?: unknown;
      } | null;
      // As the queue keeps an edit: the request trims it.
      const sent = QueueEditRequestSchema.parse({ text }).text;
      return record?.message === sent && record.fate !== 'cancelled' && record.fate !== 'timed_out';
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  };
  const typed = (): never => {
    refresh();
    throw new QueueActionError(TYPED_COPY, 'typed');
  };
  const run = async (id: string, what: Change): Promise<boolean> => {
    if (client === null) return false;
    try {
      await change(client, id, what);
    } catch (reason) {
      refresh();
      return refused(reason);
    }
    refresh();
    return true;
  };
  return {
    ...(watch === undefined ? {} : { watch }),
    ...(outbox?.sendAgain === undefined
      ? {}
      : {
          sendAgain: async record => {
            const went = (await outbox.sendAgain?.(record.sendId)) === true;
            refresh();
            return went;
          },
        }),
    edit: async (record, text) => {
      let sent = text;
      const here = await outbox?.edit(record.sendId, text, async whole => {
        sent = whole;
        return await reach(record.sendId, { route: 'PATCH', text: whole });
      });
      if (here === 'typed') {
        if (!(await madeBefore(record.sendId, sent))) return typed();
        refresh();
        return true;
      }
      if (here === 'edited') {
        refresh();
        return true;
      }
      try {
        return await run(record.sendId, { route: 'PATCH', text });
      } catch (reason) {
        if (reason instanceof QueueActionError && reason.kind === 'typed' && (await madeBefore(record.sendId, text)))
          return true;
        throw reason;
      }
    },
    cancel: async record => {
      const here = await outbox?.cancel(record.sendId, async () => await reach(record.sendId, { route: 'DELETE' }));
      if (here === 'typed') return typed();
      if (here === 'cancelled') {
        markTakenBack(record.sendId);
        refresh();
        return true;
      }
      const done = await run(record.sendId, { route: 'DELETE' });
      if (done) markTakenBack(record.sendId);
      return done;
    },
  };
};

/** What this device's outbox says about a message that has not reached the machine's queue yet. */
export interface OutboxView {
  /** Why it still waits, in plain words ("waiting for connection"), or why the machine refused it. */
  readonly reason: string;
  /** A machine answered "no": it will not leave on its own, so the person must edit or cancel it. */
  readonly refused?: true;
  /** Its place among this ferret's entries that are still on the device (1-based), and how many there are. */
  readonly position: number;
  readonly of: number;
  /** Where it is: a request is out, nothing could be sent yet, or the machine accepted it and this row waits for its record. */
  readonly phase?: OutboxPhase;
  /** For `sent`: what the machine made of it (`queued`, `delivered`). */
  readonly disposition?: string;
  /** Names of the files it carries that are not uploaded yet: they go up before the send. */
  readonly files?: readonly string[];
  /** The files it carries that are not uploaded yet, as this device holds them: a picture is drawn from its own bytes from the first moment. */
  readonly local?: readonly OutboxFile[];
  /** The files it carries that ARE uploaded: the words alone do not name them (the machine writes the list), so the bubble draws them from these. */
  readonly uploaded?: readonly UploadedFile[];
  /** The row is the machine's own; this device only keeps it drawn until the chat can show it (see {@link joinOutbox}). */
  readonly kept?: true;
  /** An answer on an agenda item, not a message of the box: it is changed and taken back on the item, never here. */
  readonly reply?: true;
}

/**
 * Adds the messages still on this device to the rows a ferret shows.
 *
 * An entry the machine already knows (a row with its id) is dropped here: the outbox forgets an entry only
 * after the machine answered, so for a moment both exist, and the machine's word is the later tick. An
 * entry with no row becomes one, wearing a `queued` queue view so the bubble offers Edit and Cancel exactly
 * as it does for a message on the machine's queue — `outbox` is what makes its tick the first one.
 */
export const joinOutbox = (
  rows: readonly LedgerSendRecord[],
  entries: readonly OutboxEntry[],
  /** The ids whose machine row is itself placed and visible in the chat (`machineShownIds`). */
  shown: ReadonlySet<string>,
): readonly LedgerSendRecord[] => {
  const known = new Set(rows.map(row => row.sendId));
  const unknown = entries.filter(entry => !known.has(entry.id));
  // The machine's row has the id but the chat does not show it yet — it is hidden as waiting in the agent's queue, or
  // its transcript row is late, or the queue's word beat the POST's answer — so this device's row stays, as the SAME row
  // under the send id, until the machine's own row is on screen.
  const kept = new Map(
    entries.filter(entry => known.has(entry.id) && !shown.has(entry.id)).map(entry => [entry.id, entry]),
  );
  const joined =
    kept.size === 0
      ? rows
      : rows.map(row => {
          const entry = kept.get(row.sendId);
          if (
            entry === undefined ||
            row.outbox !== undefined ||
            (row.fate !== 'accepted' && row.fate !== 'queued' && row.fate !== 'delivered')
          )
            return row;
          return {
            ...row,
            outbox: { reason: WAITING_REASON, phase: 'sent' as const, position: 1, of: 1, kept: true as const },
          };
        });
  if (unknown.length === 0) return joined;
  // "Nth of M" counts only what is still on this device, not what the machine already accepted.
  const waiting = unknown.filter(entry => entry.phase !== 'sent');
  return [
    ...joined,
    ...unknown.map((entry): LedgerSendRecord => {
      const delivered = entry.phase === 'sent' && entry.disposition === 'delivered';
      return {
        sendId: entry.id,
        acceptedAt: entry.createdAt,
        // As the ferret will get it, so its card is whole at the press; Edit takes the person's own words out of it.
        message: messageText(entry.message, entry.references ?? [], entry.about),
        attachmentIds: [...entry.attachmentIds],
        fate: delivered ? 'delivered' : 'accepted',
        // The machine's own word that it has it, so the row is held as "landing" until the transcript carries it.
        ...(delivered && entry.landedAt !== undefined ? { fateAt: entry.landedAt } : {}),
        senderKind: 'human',
        ...(delivered ? {} : { queue: { state: 'queued' as const, stateAt: entry.createdAt, revision: 0 } }),
        outbox: {
          reason: entry.reason ?? WAITING_REASON,
          ...(entry.refused === true ? { refused: true as const } : {}),
          phase: entry.phase ?? 'waiting',
          ...(entry.disposition === undefined ? {} : { disposition: entry.disposition }),
          position: waiting.indexOf(entry) + 1,
          of: waiting.length,
          ...(entry.files.length === 0 ? {} : { files: entry.files.map(file => file.name), local: entry.files }),
          ...(entry.uploaded === undefined || entry.uploaded.length === 0
            ? {}
            : { uploaded: entry.uploaded.map(file => ({ id: file.id, filename: file.name, mime: file.type })) }),
        },
      };
    }),
  ];
};

/** What taking one message back out of a ferret's queue came to: gone, or already in the agent's hands. */
export type QueueWithdrawal = 'withdrawn' | 'taken';

/**
 * Takes a message the owner just sent back out of the queue, the same way the chat cancels a waiting message:
 * this device's outbox first, then the machine's queue route. The machine saying it was already typed (409) or no
 * longer knows it (404) means the agent has it — `taken`, not a failure. Any other refusal throws.
 */
export const withdrawQueued = async (
  client: QueueClient | null,
  ferretId: string,
  sendId: string,
  outbox?: Pick<SendOutbox, 'edit' | 'cancel'>,
): Promise<QueueWithdrawal> => {
  try {
    const done = await queueActions(client, ferretId, () => undefined, outbox).cancel({ sendId });
    if (!done) throw new Error('That machine is not reachable from this browser.');
    return 'withdrawn';
  } catch (reason) {
    if (reason instanceof QueueActionError && reason.kind !== 'other') return 'taken';
    throw reason;
  }
};

/**
 * Undo of an Inbox reply: finds the machine the reply went to among the paired ones and withdraws the message there.
 * A machine that is no longer paired throws, so the page can say the task could not be put back honestly.
 */
export const withdrawReplyVia =
  (
    /** The half's client for a paired daemon, or `undefined` when that daemon is no longer paired. */
    clientOf: (daemon: string) => QueueClient | undefined,
    outbox: Pick<SendOutbox, 'edit' | 'cancel'>,
  ) =>
  async (task: { readonly daemon: string; readonly ferret: string }, sendId: string): Promise<QueueWithdrawal> => {
    const client = clientOf(task.daemon);
    if (client === undefined) throw new Error('That machine is no longer paired with this browser.');
    return await withdrawQueued(client, task.ferret, sendId, outbox);
  };

/**
 * WHAT THE QUEUE PAGE HOLDS OF ONE FERRET'S QUEUE: the daemon's window, plus any older pages the person asked for.
 *
 * `cursor` is where the next older page starts (`null`: the oldest message is already here) and `older` is
 * whether the person has asked for any. `walk` numbers the walk the cursor belongs to: it moves up whenever the walk
 * restarts from the window, and an older page read for one walk is never merged into another
 * ({@link extendQueueHistory}). The daemon never removes a message, so a poll that re-reads the window must not make
 * what the person already scrolled to vanish: {@link refreshQueueHistory} keeps it.
 */
export interface QueueHistory {
  readonly messages: readonly QueuedMessage[];
  readonly cursor: string | null;
  readonly older: boolean;
  readonly walk: number;
}

/** The window the daemon answered, nothing older asked for yet. */
export const startQueueHistory = (page: QueuePageRead): QueueHistory => ({
  messages: page.messages,
  cursor: page.nextCursor,
  older: false,
  walk: 0,
});

/** A message that can still move: the daemon always carries these on the window, wherever they sit. */
const isOpenState = (message: QueuedMessage): boolean =>
  message.state === 'queued' || message.state === 'typing' || message.state === 'unconfirmed';

/**
 * How far along its life a state is. A message only moves forward (a refused typing aside), so of two reads that
 * cannot be told apart by a version or an instant, the one further along is the later look.
 */
const PROGRESS: Readonly<Record<QueuedMessage['state'], number>> = {
  queued: 0,
  typing: 1,
  unconfirmed: 2,
  delivered: 3,
  read: 4,
  cancelled: 4,
  failed: 4,
};

/**
 * The fresher of one message as held and as just read, never a regression.
 *
 * The daemon stamps every message with a `version` that only grows (the position in its log of the message's latest
 * change), so with one on both the higher wins and an equal one is the same fact. Without one (the field is optional on the
 * wire) the later revision (an edit) wins, then the later `stateAt` (a move), and on a tie the one further along — a clock
 * tick is not a mutation, so two moves can share an instant and the later read is not always the later fact. Equally
 * far along, the incoming read is the newer look at the same state. A message repeated across pages is thereby held
 * once, in the newest state either read saw.
 */
const fresherMessage = (held: QueuedMessage, incoming: QueuedMessage): QueuedMessage => {
  if (held.version !== undefined && incoming.version !== undefined)
    return incoming.version > held.version ? incoming : held;
  if (incoming.revision !== held.revision) return incoming.revision > held.revision ? incoming : held;
  const later = Date.parse(incoming.stateAt) - Date.parse(held.stateAt);
  if (later !== 0) return later > 0 ? incoming : held;
  return PROGRESS[incoming.state] >= PROGRESS[held.state] ? incoming : held;
};

const byAgeThenId = (left: QueuedMessage, right: QueuedMessage): number =>
  Date.parse(left.enqueuedAt) - Date.parse(right.enqueuedAt) || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);

/** The messages of two reads as one set by id, the fresher of a repeated id kept, oldest first. */
const mergeMessages = (
  held: readonly QueuedMessage[],
  incoming: readonly QueuedMessage[],
): readonly QueuedMessage[] => {
  const merged = new Map(held.map(message => [message.id, message]));
  for (const message of incoming) {
    const have = merged.get(message.id);
    merged.set(message.id, have === undefined ? message : fresherMessage(have, message));
  }
  return [...merged.values()].sort(byAgeThenId);
};

/**
 * A fresh read of the window applied over what is held. Until the person asks for older messages it IS the
 * window. After, every message already shown stays (a new arrival pushes the window's edge up by one, and
 * the message that fell off it is in no older page this person has not already read) and the fresher read wins
 * for every id it carries.
 *
 * One thing cannot be kept as it is: a message held as still moving that the window no longer carries has finished
 * since, and the daemon's walk leaves it out of every older page (it was open when the walk began), so its new state is
 * unknown and would never come. It is let go and the WALK restarts from the window's edge — a new walk number, so no
 * older page still in the air for the old one is merged — while every other message stays on screen; the restarted walk
 * meets the finished one again, in its new state, where it belongs.
 */
export const refreshQueueHistory = (held: QueueHistory | undefined, fresh: QueuePageRead): QueueHistory => {
  if (held === undefined || !held.older) return { ...startQueueHistory(fresh), walk: held?.walk ?? 0 };
  const inWindow = new Set(fresh.messages.map(message => message.id));
  const gone = held.messages.filter(message => !inWindow.has(message.id) && isOpenState(message));
  if (gone.length === 0)
    return {
      messages: mergeMessages(held.messages, fresh.messages),
      cursor: held.cursor,
      older: true,
      walk: held.walk,
    };
  const letGo = new Set(gone.map(message => message.id));
  return {
    messages: mergeMessages(
      held.messages.filter(message => !letGo.has(message.id)),
      fresh.messages,
    ),
    cursor: fresh.nextCursor,
    older: true,
    walk: held.walk + 1,
  };
};

/** The place an older page was asked from: the walk and the cursor it was read at. */
export interface OlderRequest {
  readonly walk: number;
  readonly cursor: string;
}

/** The request for the page that follows `held`, or `undefined` when it reached the oldest message. */
export const olderRequest = (held: QueueHistory): OlderRequest | undefined =>
  held.cursor === null ? undefined : { walk: held.walk, cursor: held.cursor };

/**
 * An older page read from `from`, added to what is held; a message is held once, in the fresher state of the two
 * reads — a message that was open when the first page was cut and closed before this one arrives is the same bubble
 * in its newest state, never the stale one nor a second one.
 *
 * A page answers the walk and cursor it was asked from. Merged into a history whose walk has restarted or whose
 * cursor has moved on, it would hand that history a cursor that skips what the restart brought back, so it is not
 * merged: `held` comes back unchanged and the caller asks again from where the history stands now.
 */
export const extendQueueHistory = (held: QueueHistory, page: QueuePageRead, from?: OlderRequest): QueueHistory =>
  from !== undefined && (from.walk !== held.walk || from.cursor !== held.cursor)
    ? held
    : { messages: mergeMessages(held.messages, page.messages), cursor: page.nextCursor, older: true, walk: held.walk };
