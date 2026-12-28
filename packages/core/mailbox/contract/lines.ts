/**
 * The LINES of the two JSONL files the Mailbox is written against, `queue.jsonl` and `sends.jsonl`, as the stores write
 * them. They live under `state/conversation/<ferret>/` and stay there: the files are Conversation's to DECLARE and
 * open (its state port), the Mailbox owns what the lines MEAN. A line is not the wire view of the thing it records: the
 * view of a queued message or a send is what a route returns (`QueuedMessageSchema`, `SendRecordSchema`), and each is a
 * fold or a projection of these lines. Exported so anything that reads a file by hand (a tool, a test, a later reader)
 * parses it with the schema the writer is tested against.
 */
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import {
  QueuedMessageIdSchema,
  QueuedMessageSchema,
  QueuePromotionSchema,
  QueuedMessageStateSchema,
  QueueAuthorSchema,
  QueueWaitReasonSchema,
  SendCancelEffectSchema,
  SendEvidenceSchema,
  SendPathSchema,
  SenderKindSchema,
  SendUnaccountedReasonSchema,
} from './wire-send.ts';

const NonNegativeInteger = z.number().int().nonnegative();
const PositiveInteger = z.number().int().positive();

// queue.jsonl ───────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * One line of `queue.jsonl`: the queue as a LOG OF WHAT HAPPENED. Every line names the message it moves, and the fold
 * (`foldQueue`) applies only what is legal from where that message stands, so a line replayed twice or out of order
 * changes nothing it should not.
 */
export const QueueEventSchema = z.discriminatedUnion('kind', [
  /** A message was accepted into the queue, whole, exactly as it was first sent. */
  z.object({ v: z.literal(1), kind: z.literal('enqueued'), at: InstantSchema, message: QueuedMessageSchema }),
  /** Its text was replaced while it was still waiting; `revision` is the one it becomes. */
  z.object({
    v: z.literal(1),
    kind: z.literal('edited'),
    at: InstantSchema,
    id: QueuedMessageIdSchema,
    text: z.string(),
    revision: z.number().int().min(2),
  }),
  /** It moved to `state`. */
  z.object({
    v: z.literal(1),
    kind: z.literal('moved'),
    at: InstantSchema,
    id: QueuedMessageIdSchema,
    state: QueuedMessageStateSchema,
    failure: z.string().optional(),
    /**
     * Beside a move to `typing`: this message goes out inside the combined turn sent under that id (the oldest member's
     * own id, so the lead carries its own). Absent: it is sent alone, under its own id.
     */
    batch: z.string().min(1).optional(),
  }),
  /** Why it is still waiting changed; no `reason` means nothing but its turn is in its way. */
  z.object({
    v: z.literal(1),
    kind: z.literal('waiting'),
    at: InstantSchema,
    id: QueuedMessageIdSchema,
    reason: QueueWaitReasonSchema.optional(),
    /** The send of this ferret's own whose unsubmitted text holds the box (B144); only beside `draft`. */
    behind: z.string().min(1).optional(),
  }),
  /**
   * An action or fyi answered what its receiver waits on, so it goes as urgent. The message keeps its `lane` and gains
   * `promoted`, so a person can see why it jumped ahead. Legal only while it still waits; written once.
   */
  z.object({
    v: z.literal(1),
    kind: z.literal('promoted'),
    at: InstantSchema,
    id: QueuedMessageIdSchema,
    to: QueuePromotionSchema,
  }),
]);
export type QueueEvent = z.infer<typeof QueueEventSchema>;

/**
 * A message that outlived the segment it was accepted in: the message WITH its `version` (the fold's 1-based position
 * of its latest change — required here, since it can no longer be recomputed from lines that were rotated away) and its
 * `order`, the 0-based index of when it was first accepted, so a list stays "in the order first accepted".
 */
export const SegmentMessageSchema = z.strictObject({
  order: NonNegativeInteger,
  message: QueuedMessageSchema.required({ version: true }),
});
export type SegmentMessage = z.infer<typeof SegmentMessageSchema>;

/**
 * The ONE line of a rotated `queue.jsonl` that is not an event: its FIRST (a live SEGMENT's header). A queue is a log
 * that is rotated, so it never grows without bound: when the live segment reaches its limit, its FINAL messages are
 * sealed into a shard (`QueueShardSchema`) and its OPEN ones are carried into the next segment in a carry file
 * (`QueueCarrySchema`), which is a document and so has no record cap a long message could pass.
 *
 * - `base`: how many events came before this segment. The event on line `i` after the header (1-based) is at position
 *   `base + i`, which is a message's `version` — so versions survive a rotation unchanged.
 * - `accepted`: how many messages were first accepted before this segment (the next message's `order`).
 * - `carried`: how many open messages the segment's carry file (named for its `base`) holds; none when 0.
 *
 * A file with no header is a segment with base 0, nothing accepted and nothing carried: every log written before
 * rotation existed reads exactly as it did.
 */
export const QueueSegmentHeaderSchema = z.strictObject({
  v: z.literal(1),
  kind: z.literal('segment'),
  base: NonNegativeInteger,
  accepted: NonNegativeInteger,
  carried: NonNegativeInteger,
});
export type QueueSegmentHeader = z.infer<typeof QueueSegmentHeaderSchema>;

// sends.jsonl ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** A fate as the ledger writes it: the wire's, and `withdrawn` (nothing was ever typed; the id may start over). */
export const SendLineFateSchema = z.enum([
  'accepted',
  'queued',
  'delivered',
  'unaccounted',
  'timed_out',
  'withdrawn',
  'cancelled',
]);

/**
 * One line of `sends.jsonl`: the daemon's own record of a send, appended whole at every change (accept, revise, settle,
 * withdraw), the last line for a `sendId` winning. Unlike the wire view it has no `v`, carries the daemon's bookkeeping
 * (`submitNudges`, `retractionRepairs`, `rewind`, `busyTyped`, `untyped`, `noticesOwed`, `passive`, `passiveNotices`, `passiveBlock`, `evidenceNotBefore`, `matchText`, `payloadFile`: none of it leaves the daemon), and
 * adds `at`, when this line was written, and `reason`, only on a withdrawal.
 */
export const SendLineSchema = z.strictObject({
  messageComplete: z.literal(true).optional(),
  owner: z.enum(['mailbox', 'tail']).optional(),
  retryOf: z.string().min(1).optional(),
  evidenceAliases: z.array(z.string().min(1)).readonly().optional(),
  sendId: z.string().min(1),
  acceptedAt: InstantSchema,
  acceptedTurn: NonNegativeInteger,
  path: SendPathSchema,
  message: z.string(),
  matchText: z.string().optional(),
  turn: NonNegativeInteger.optional(),
  attachmentIds: z.array(z.string()).optional(),
  attachmentNames: z.array(z.string().max(255)).optional(),
  from: z.string().optional(),
  fromName: z.string().optional(),
  senderKind: SenderKindSchema.optional(),
  /** The messages one combined turn carries, oldest first; only on the one row such a delivery is ledgered under. */
  batch: z.array(z.strictObject({ queueId: z.string().min(1), from: z.string().min(1) })).optional(),
  by: QueueAuthorSchema.optional(),
  replyExpected: z.boolean().optional(),
  payloadFile: z.string().optional(),
  held: z.boolean().optional(),
  fate: SendLineFateSchema,
  fateAt: InstantSchema.optional(),
  evidence: SendEvidenceSchema.optional(),
  unaccountedReason: SendUnaccountedReasonSchema.optional(),
  queuedAt: InstantSchema.optional(),
  queueProof: z.enum(['transcript', 'pane']).optional(),
  attempt: PositiveInteger.optional(),
  attemptAt: InstantSchema.optional(),
  /** A repair of text the harness took back: only a transcript input at or after this Enter proves delivery. */
  evidenceNotBefore: InstantSchema.optional(),
  deadlineAt: InstantSchema.optional(),
  retryable: z.boolean().optional(),
  typedNotSent: z.boolean().optional(),
  submitNudges: NonNegativeInteger.optional(),
  retractionRepairs: NonNegativeInteger.optional(),
  /** Whether the box was seen holding this delivered send's rewound text (`seen`), and then without it (`cleared`: finished for good). */
  rewind: z.enum(['seen', 'cleared']).optional(),
  busyTyped: z.boolean().optional(),
  untyped: z.boolean().optional(),
  /** When an untyped send was said to be stuck (`stuckAlarmMs`); cleared once a try types it or it settles. */
  stuckAt: InstantSchema.optional(),
  cancelEffect: SendCancelEffectSchema.optional(),
  /** The failure notices a final fate still owes its senders, shortened one member at a time as each is sent. */
  noticesOwed: z.array(z.strictObject({ from: z.string().min(1), sendId: z.string().min(1) })).optional(),
  /** A passive inbox receipt (the Warden's notice to a live autonomous lead): never typed, queued, retried or submitted. */
  passive: z.literal(true).optional(),
  /** The passive receipts this independently requested turn carried, and the daemon-authored block typed after its own words. */
  passiveNotices: z.array(z.string().min(1)).optional(),
  passiveBlock: z.string().optional(),
  at: InstantSchema,
  reason: z.string().optional(),
});
export type SendLine = z.infer<typeof SendLineSchema>;
