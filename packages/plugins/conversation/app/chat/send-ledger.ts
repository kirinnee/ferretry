// THE SEND LEDGER, BROWSER SIDE.
//
// One job: turn the daemon's send list plus its live `control.send_*` events
// into the rows a reader sees for messages that are not (yet) visible as
// transcript records — and do it without ever inventing a delivery.
//
// The browser never decides delivery. An earlier design inferred it from the
// turn counter, and a corpus audit of 1,826 transcripts killed that outright:
// the harness drains a queued message mid-turn in most cases, and drains are
// batched, so a turn advance is not evidence about any particular send. The
// daemon's ledger owns fate; this module renders that decision and performs no
// content matching of its own to establish it.
//
// WHY THIS PARSES BY HAND INSTEAD OF USING `SendRecordSchema`.
//
// `@ferretry/protocol` describes the row a current daemon emits, and rejecting
// a row whole is right for a daemon request. It is wrong for this read model: a
// daemon NEWER than this public bundle may widen `fate`, `path`, or the
// evidence enums at any time, and a static site cannot be redeployed in step
// with every daemon a reader pairs. Failing closed there would blank the
// ledger — the reader would see no trace of a message that exists. So unknown
// values degrade field by field, and the row survives.

import { heldRead, type PluginClient } from '@ferretry/kernel/manifest';
import type { z } from 'zod';
import { isCarriedNoteSend } from '@ferretry/core-mailbox/contract';
import type {
  SendCancelEffectSchema,
  SendFate,
  SendPath,
  SenderKind,
  SendUnaccountedReason,
} from '@ferretry/core-mailbox/contract';
import type { OutboxView, QueueView } from '../queue/send-queue.ts';

/** What cancelling did to the agent's screen. */
type SendCancelEffect = z.infer<typeof SendCancelEffectSchema>;

/**
 * Slack when joining a durable row to the optimistic row that caused it. The
 * daemon stamps `acceptedAt` from its own clock, which can sit slightly behind
 * the browser's.
 */
export const RECORD_CLOCK_SLACK_MS = 5_000;

/**
 * The citation a daemon supplies for a delivered send. Only `key` is required:
 * every other field is dropped when this build does not recognise it, because
 * an unreadable tier must not make an otherwise usable citation unusable.
 */
interface LedgerSendEvidence {
  readonly key: string;
  readonly kind?: 'chat.user' | 'queued_command' | 'response_item';
  readonly tier?: 'queue-file-id' | 'turn-instruction' | 'exact-text' | 'merged-text';
  /** The harness family or key the evidence names, as the daemon wrote it. */
  readonly harness?: string;
  readonly proof?: 'normal-user-record' | 'native-queue-drain';
  readonly observedAt?: string;
  readonly originatedAt?: string;
  readonly matchedTurn?: number;
  readonly shapeVersion?: number;
}

/**
 * The browser's tolerant read model of a protocol send row. Everything the
 * daemon may legitimately omit or widen is optional here; `payloadFile` is
 * absent by design, because private payload paths do not cross the API
 * boundary in this protocol.
 */
export interface LedgerSendRecord {
  readonly sendId: string;
  readonly acceptedAt: string;
  readonly message: string;
  readonly attachmentIds: readonly string[];
  readonly fate: SendFate;
  readonly v?: number;
  readonly acceptedTurn?: number;
  readonly path?: SendPath;
  readonly matchText?: string;
  readonly turn?: number;
  readonly from?: string;
  readonly fromName?: string;
  readonly senderKind?: SenderKind;
  /** Who sent it, as data, for a send that never went through the queue (an interactive ferret's board nudge). */
  readonly by?: LedgerSender;
  readonly replyExpected?: true;
  readonly held?: true;
  readonly withdrawn?: true;
  readonly fateAt?: string;
  readonly unaccountedReason?: SendUnaccountedReason;
  readonly opportunityAt?: string;
  readonly unaccountedDeadline?: string;
  readonly hardDeadline?: string;
  readonly timeoutFrozenAt?: string;
  readonly evidence?: LedgerSendEvidence;
  readonly queuedAt?: string;
  /** 1 for the first transport; each re-attempt under the same id adds one. */
  readonly attempt?: number;
  readonly attemptAt?: string;
  /** True only on a send the daemon PROVED never arrived, so retrying it cannot duplicate it. */
  readonly retryable?: true;
  /** The message is sitting typed in the agent’s composer and was never submitted. */
  readonly typedNotSent?: true;
  /**
   * When the daemon said this send is STUCK: nothing could be typed for it past its limit, because the agent’s input
   * box could not be proven empty. The daemon keeps trying; only an open send carries it.
   */
  readonly stuckAt?: string;
  /** What a `cancelled` fate did to the agent’s screen. */
  readonly cancelEffect?: SendCancelEffect;
  /**
   * THIS BROWSER COULD NOT READ THE LEDGER, so the fate above is the last one it saw rather than the
   * daemon's current word. Never on the wire: {@link markLedgerUnread} sets it on open rows only.
   */
  readonly unread?: LedgerUnread;
  /**
   * An answer on an item of which NOTHING was typed: the machine never gives one up, it sends it again under its next id. `stopped`: not before
   * the ferret runs again. Never on the wire: `joinQueue` sets it.
   */
  readonly answerWaits?: 'stopped' | 'again';
  /** Where this device's outbox has this message, while it has not reached the machine's queue (`send-queue.ts`). */
  readonly outbox?: OutboxView;
  /** Where the durable queue has this message (`send-queue.ts`); absent for a message the queue never held. */
  readonly queue?: QueueView;
}

/** Since when the ledger could not be read, and why, in the failure's own words. */
interface LedgerUnread {
  readonly since: string;
  readonly reason: string;
}

/**
 * How long the ledger may go unread before an open row stops claiming to know where its message is.
 * A few polls' worth, so one dropped read during a reconnect does not flicker every row.
 */
export const LEDGER_UNREAD_GRACE_MS = 15_000;

/**
 * Says, on every row still open, that its fate is no longer being read.
 *
 * WHY THIS EXISTS. A phone on the relay showed a message as "Sending" for as long as anyone looked,
 * because the only thing that moves a row is a successful read of `/sends`, and every way that read
 * could fail — a carrier that stopped answering, a refusal, a page this bundle could not parse — was
 * silently dropped ("the sends are an overlay"). The row then kept the last fate it had seen, and
 * "the daemon has it and is checking" stayed on screen long after the daemon had settled it. A
 * settled row is left alone: delivered, cancelled, unconfirmed and failed are already final words.
 */
export const markLedgerUnread = (
  records: readonly LedgerSendRecord[],
  problem: { readonly reason: string; readonly lastReadAt: number; readonly nowMs: number },
): LedgerSendRecord[] => {
  if (problem.nowMs - problem.lastReadAt < LEDGER_UNREAD_GRACE_MS) return [...records];
  const unread: LedgerUnread = { since: new Date(problem.lastReadAt).toISOString(), reason: problem.reason };
  return records.map(record =>
    record.fate === 'accepted' || record.fate === 'queued' ? { ...record, unread } : record,
  );
};

/**
 * A send the ledger gave up on only because its session ended. The ledger could not know whether the agent
 * had it first, so this is NOT "not delivered": it reads as unconfirmed and offers no one-tap retry.
 */
export const isSessionEndedTimeout = (record: LedgerSendRecord): boolean =>
  record.fate === 'timed_out' && record.unaccountedReason === 'ferret_ended';

/** How a page holds its rows: a value, or an update of the rows it already has (React's `setState`). */
export type LedgerRowsSetter = (
  next: readonly LedgerSendRecord[] | ((rows: readonly LedgerSendRecord[]) => readonly LedgerSendRecord[]),
) => void;

/**
 * One workspace's ledger feed: every read's rows, and every failed read said on the rows it left.
 * "Since" counts from the feed's own start, so a workspace that never managed a read says so after
 * the grace rather than inheriting another workspace's last success.
 */
export const ledgerFeed = (
  setRows: LedgerRowsSetter,
  now: () => number = Date.now,
): {
  readonly onSends: (rows: readonly LedgerSendRecord[]) => void;
  readonly onSendsFailed: (reason: string) => void;
} => {
  let lastReadAt = now();
  return {
    onSends: rows => {
      lastReadAt = now();
      setRows(rows);
    },
    onSendsFailed: reason => setRows(rows => markLedgerUnread(rows, { reason, lastReadAt, nowMs: now() })),
  };
};

/**
 * One read of a session's ledger, as the rows the daemon sent: parsed by THIS app rather than the typed client.
 *
 * `The typed sends read` validates the page with `SendRecordSchema`, whose enums are closed, so a row
 * carrying one value this bundle has never heard of — a daemon a release ahead, a new evidence tier —
 * rejected the WHOLE page, and the tolerant parser below never saw it. That is exactly the failure its
 * header says it exists to prevent: a reader on an older bundle watched a delivered message read
 * "Sending" forever. The request is the same route; only the reading changed.
 *
 * The rows come back UNPARSED, because the session cache keeps them as the daemon sent them — a row
 * this bundle cannot read may be one the next bundle can. `parseLedgerSendsResponse` reads them.
 *
 * THE POLL COSTS NOTHING WHEN NOTHING MOVED. The chat reads this every few seconds and a lead's ledger is megabytes,
 * so the read goes through the held-read memory (`heldRead`): it sends the etag of the answer it holds, a `304` is that
 * answer again, and a send settling is a new etag and a whole new answer.
 *
 * GAP(app-shell): today this read had its own 20-second bound, shorter than the client's default; the plugin client's
 * `call` takes no per-call timeout, so the read is bounded by the shell's.
 */
export const readLedgerSends = async (
  client: Pick<PluginClient, 'call' | 'conditional'>,
  ferretId: string,
): Promise<readonly unknown[]> =>
  ledgerRows((await heldRead(client, 'GET /v1/ferrets/:ferretId/sends', { params: { ferretId } })).body);

const FATES: ReadonlySet<string> = new Set<SendFate>([
  'accepted',
  'queued',
  'delivered',
  'unaccounted',
  'timed_out',
  'cancelled',
]);
const PATHS: ReadonlySet<string> = new Set<SendPath>([
  'direct',
  'turn-file',
  'native-inline',
  'native-file',
  'revive',
  'revive-queue',
  'channel',
]);
const REASONS: ReadonlySet<string> = new Set<SendUnaccountedReason>([
  'timeout',
  'ferret_ended',
  'composer_discarded',
  'transcript_unreadable',
  'transcript_unbound',
  'pane_unreadable',
  'blocked_by_prompt',
  'revive_unconfirmed',
  'landing_unconfirmed',
  'typed_not_submitted',
  'not_delivered',
]);
const CANCEL_EFFECTS: ReadonlySet<string> = new Set<SendCancelEffect>([
  'cleared',
  'not_in_pane',
  'left_in_queue',
  'left_in_composer',
]);
const SENDERS: ReadonlySet<string> = new Set<SenderKind>(['human', 'agent', 'daemon']);

const str = (value: unknown): string | undefined => (typeof value === 'string' && value.length > 0 ? value : undefined);

const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const attachmentIds = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((id): id is string => typeof id === 'string' && /^att_[a-f0-9]{64}$/iu.test(id))
    : [];

const literal = <T extends string>(value: unknown, allowed: readonly T[]): T | undefined =>
  typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : undefined;

const parseEvidence = (value: unknown): LedgerSendEvidence | undefined => {
  if (value === null || typeof value !== 'object') return undefined;
  const source = value as Record<string, unknown>;
  const key = str(source['key']);
  // Evidence without a key cannot be deduped or trusted as an anchor, so it is
  // dropped rather than half-kept. The fate stays whatever the daemon said:
  // this module refuses to carry an unusable citation, not to second-guess the
  // decision the citation was for.
  if (key === undefined) return undefined;
  return {
    key,
    ...optional('kind', literal(source['kind'], ['chat.user', 'queued_command', 'response_item'] as const)),
    ...optional(
      'tier',
      literal(source['tier'], ['queue-file-id', 'turn-instruction', 'exact-text', 'merged-text'] as const),
    ),
    ...optional('harness', str(source['harness'])),
    ...optional('proof', literal(source['proof'], ['normal-user-record', 'native-queue-drain'] as const)),
    ...optional('observedAt', str(source['observedAt'])),
    ...optional('originatedAt', str(source['originatedAt'])),
    ...optional('matchedTurn', num(source['matchedTurn'])),
    ...optional('shapeVersion', num(source['shapeVersion'])),
  };
};

/** Spreads a field only when it is present, keeping `exactOptionalPropertyTypes` honest. */
const optional = <K extends string, V>(name: K, value: V | undefined): Partial<Record<K, V>> =>
  value === undefined ? {} : ({ [name]: value } as Record<K, V>);

/**
 * Parses one wire row.
 *
 * Returns null only when the row has no usable IDENTITY (`sendId`/`acceptedAt`)
 * — a row that cannot be keyed or placed is worse than absent, because it would
 * merge unpredictably.
 *
 * THE FATE DEFAULT IS THE LOAD-BEARING LINE. A daemon newer than this bundle
 * may report a state this build has never heard of. Reading it as `accepted`
 * keeps the message visible and claims nothing; reading it as `delivered` would
 * silently assert that an unverified message reached the agent.
 */
/** Who a send is from, as the daemon says it: the part of this row the sender chip and the system rows read. */
export interface LedgerSender {
  readonly kind: 'owner' | 'ferret' | 'ferretry';
  readonly name?: string;
  readonly feature?: string;
}

const parseLedgerSender = (raw: unknown): LedgerSender | undefined => {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const row = raw as Record<string, unknown>;
  const kind = literal(row['kind'], ['owner', 'ferret', 'ferretry'] as const);
  if (kind === undefined) return undefined;
  return { kind, ...optional('name', str(row['name'])), ...optional('feature', str(row['feature'])) };
};

export const parseLedgerSendRecord = (raw: unknown): LedgerSendRecord | null => {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const sendId = str(row['sendId']);
  const acceptedAt = str(row['acceptedAt']);
  if (sendId === undefined || acceptedAt === undefined) return null;
  return {
    sendId,
    acceptedAt,
    message: typeof row['message'] === 'string' ? row['message'] : '',
    attachmentIds: attachmentIds(row['attachmentIds']),
    fate: (literal(row['fate'], [...FATES] as SendFate[]) ?? 'accepted') as SendFate,
    ...optional('v', num(row['v'])),
    ...optional('acceptedTurn', num(row['acceptedTurn'])),
    ...optional('path', literal(row['path'], [...PATHS] as SendPath[])),
    ...optional('matchText', str(row['matchText'])),
    ...optional('turn', num(row['turn'])),
    ...optional('from', str(row['from'])),
    ...optional('fromName', str(row['fromName'])),
    ...optional('senderKind', literal(row['senderKind'], [...SENDERS] as SenderKind[])),
    ...optional('by', parseLedgerSender(row['by'])),
    ...(row['replyExpected'] === true ? { replyExpected: true as const } : {}),
    ...(row['held'] === true ? { held: true as const } : {}),
    ...(row['withdrawn'] === true ? { withdrawn: true as const } : {}),
    ...optional('fateAt', str(row['fateAt'])),
    ...optional('unaccountedReason', literal(row['unaccountedReason'], [...REASONS] as SendUnaccountedReason[])),
    ...optional('opportunityAt', str(row['opportunityAt'])),
    ...optional('unaccountedDeadline', str(row['unaccountedDeadline'])),
    ...optional('hardDeadline', str(row['hardDeadline'])),
    ...optional('timeoutFrozenAt', str(row['timeoutFrozenAt'])),
    ...optional('evidence', parseEvidence(row['evidence'])),
    ...optional('queuedAt', str(row['queuedAt'])),
    ...optional('attempt', num(row['attempt'])),
    ...optional('attemptAt', str(row['attemptAt'])),
    ...(row['retryable'] === true ? { retryable: true as const } : {}),
    ...(row['typedNotSent'] === true ? { typedNotSent: true as const } : {}),
    ...optional('stuckAt', str(row['stuckAt'])),
    ...optional('cancelEffect', literal(row['cancelEffect'], [...CANCEL_EFFECTS] as SendCancelEffect[])),
  };
};

/** The rows of the endpoint envelope, or of a bare array (an older or hand-rolled daemon). */
export const ledgerRows = (raw: unknown): readonly unknown[] =>
  Array.isArray(raw)
    ? raw
    : raw !== null && typeof raw === 'object' && Array.isArray((raw as { sends?: unknown }).sends)
      ? (raw as { sends: unknown[] }).sends
      : [];

/**
 * Parses the endpoint envelope. Tolerates a bare array (an older or hand-rolled
 * daemon) and drops unusable rows individually, so one malformed row cannot
 * blank the whole ledger.
 */
export const parseLedgerSendsResponse = (raw: unknown): LedgerSendRecord[] => {
  const parsed: LedgerSendRecord[] = [];
  for (const row of ledgerRows(raw)) {
    const record = parseLedgerSendRecord(row);
    if (record !== null) parsed.push(record);
  }
  return parsed;
};

/**
 * Fate ordering. Within one delivery attempt a send only moves up this ladder:
 * accepted → queued (the harness holds it) → unaccounted or timed out (the
 * daemon settled it unproven) → cancelled (a person took it back) → delivered (proof arrived,
 * which outranks a cancel: a message the agent read was read). Nothing legitimately
 * moves down within an attempt; a RE-attempt starts the ladder again.
 */
const FATE_RANK: Record<SendFate, number> = {
  accepted: 0,
  queued: 1,
  unaccounted: 2,
  timed_out: 2,
  cancelled: 3,
  delivered: 4,
};

/**
 * Should `incoming` replace `existing` for the same sendId?
 *
 * A RETRY IS A NEW ATTEMPT, NOT A REGRESSION. Retrying reuses the original
 * request id — the point of an idempotency key — so a retried send arrives
 * under the same sendId with a newer `acceptedAt`. That separates "the daemon
 * accepted this again" from "a stale response is trying to un-say what we
 * already know", which is why the attempt clock is checked before the ladder.
 *
 * Within one attempt the ladder is enforced, so an out-of-order older fetch can
 * neither flip a confirmed message back to unconfirmed nor restore queued over
 * an honest unconfirmed. Equal rank still replaces, so a fresher snapshot of
 * the same fate delivers its updated deadlines.
 */
const supersedes = (incoming: LedgerSendRecord, existing: LedgerSendRecord): boolean => {
  const incomingAt = Date.parse(incoming.acceptedAt);
  const existingAt = Date.parse(existing.acceptedAt);
  if (Number.isFinite(incomingAt) && Number.isFinite(existingAt) && incomingAt !== existingAt)
    return incomingAt > existingAt;
  // The same send typed again under its own id is a NEWER attempt: it may move
  // a settled row back to sending, which is the truth about a re-attempt.
  const incomingAttempt = incoming.attempt ?? 1;
  const existingAttempt = existing.attempt ?? 1;
  if (incomingAttempt !== existingAttempt) return incomingAttempt > existingAttempt;
  // Same attempt. A tombstone is sticky: the caller was told synchronously and
  // still holds the message, so only a genuinely newer attempt may undo it.
  if (existing.withdrawn === true && incoming.withdrawn !== true) return false;
  return FATE_RANK[incoming.fate] >= FATE_RANK[existing.fate];
};

/** The time a row is sorted by: when the person said it if the queue says so (a spoken line tried again is accepted again), else when it was accepted. */
const sortTime = (record: LedgerSendRecord): number => Date.parse(record.queue?.saidAt ?? record.acceptedAt) || 0;

/**
 * Folds snapshots by sendId and returns them newest-first.
 *
 * The ledger is a log of full-row snapshots, so folding is the whole merge, and
 * it is NOT last-wins: the initial list and live-event refreshes are separate
 * responses that can land out of order, and last-wins would let a snapshot
 * taken before a transition overwrite the transition. `supersedes` makes the
 * fold order-independent instead.
 *
 * TOMBSTONES MUST REACH THIS FUNCTION — DO NOT FILTER THEM AT PARSE TIME.
 * The endpoint deliberately includes withdrawn rows: that is the RETRACTION
 * mechanism. After `control.send_withdrawn` the refresh re-reads the endpoint,
 * the tombstone arrives, and folding it over the previously fetched accepted
 * row is the only thing that removes that row from the UI. Strip tombstones
 * upstream as a "cleanup" and a withdrawn send keeps its accepted chip forever,
 * because nothing else ever contradicts it.
 *
 * So the drop happens HERE, on the folded output, after the tombstone has had
 * its chance to supersede. An audit surface that wants to SHOW attempted-and-
 * refused sends must read `parseLedgerSendsResponse` output directly.
 */
export const foldLedgerSendRecords = (...groups: readonly (readonly LedgerSendRecord[])[]): LedgerSendRecord[] => {
  const byId = new Map<string, LedgerSendRecord>();
  for (const group of groups) {
    for (const record of group) {
      const existing = byId.get(record.sendId);
      if (existing !== undefined && !supersedes(record, existing)) continue;
      byId.set(record.sendId, record);
    }
  }
  return (
    [...byId.values()]
      // A note that goes with the next message is told to the agent there: it is no message of its own in the chat.
      .filter(record => record.withdrawn !== true && !isCarriedNoteSend(record))
      .sort((a, b) => sortTime(b) - sortTime(a))
  );
};
