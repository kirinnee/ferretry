import { createHash } from 'node:crypto';
import { canonicalJson } from '@ferretry/std';
import { z } from 'zod';
import { RequestIdSchema } from '../../../contract/request-id.ts';
import type { AgendaLedger, AgendaMutation } from './state-machine.ts';

/**
 * THE RECEIPT OF AN APPLIED ANSWER, KEPT IN THE BOARD'S OWN DOCUMENT.
 *
 * A human's answer carries an `x-fy-request-id`. When the answer is applied, the ledger that holds the answer also
 * holds this receipt, written by the SAME atomic write: a crash leaves both or neither, never an applied answer that
 * a resend could apply again. A receipt keeps the id, a fingerprint of what was asked and the instant — no answer
 * text, no note, no input-request material, no response body.
 *
 * KEPT AS A LIST, never a record keyed by the id: an id is a client's word, and a word like `__proto__` or
 * `constructor` must find its receipt exactly as any other id does (a record loses `__proto__` on parse and answers
 * `constructor` from the prototype).
 *
 * BOUND. The last {@link MAX_REQUEST_RECEIPTS} per ferret, none older than {@link REQUEST_RECEIPT_LIFETIME_MS}. A
 * human answers a few times a day, so the count is a ceiling a board does not reach, and the age keeps the document
 * (rewritten on every change) small. The age is applied when a receipt is LOOKED UP too, not only when the next one is
 * written, so a quiet board treats an id older than the age the same way a busy one does: as a new answer. The
 * first-answer guard still holds it while the answer is with the ferret.
 */
export const MAX_REQUEST_RECEIPTS = 512;
export const REQUEST_RECEIPT_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

export const RequestReceiptSchema = z.strictObject({
  id: RequestIdSchema,
  key: z.string().regex(/^[0-9a-f]{64}$/u),
  at: z.iso.datetime(),
});
const RequestReceiptsSchema = z.array(RequestReceiptSchema);

export type RequestReceipt = z.infer<typeof RequestReceiptSchema>;
export type RequestReceipts = readonly RequestReceipt[];

/** What a call to apply under: the client's id, and the fingerprint of the request and its caller. */
export interface RequestStamp {
  readonly id: string;
  readonly key: string;
}

/** The receipt `id` holds among `held` and is still within its age at `now`; `undefined` when there is none. Pure. */
export function receiptFor(held: RequestReceipts | undefined, id: string, now: string): RequestReceipt | undefined {
  const horizon = Date.parse(now) - REQUEST_RECEIPT_LIFETIME_MS;
  return held?.find(receipt => receipt.id === id && Date.parse(receipt.at) >= horizon);
}

/**
 * The receipts as the ledger now holds them, with this one added (replacing any older one of the same id), the expired
 * dropped and the oldest past `max` dropped, newest first. Pure.
 */
export function withReceipt(
  held: RequestReceipts | undefined,
  stamp: RequestStamp,
  at: string,
  max = MAX_REQUEST_RECEIPTS,
): RequestReceipt[] {
  const horizon = Date.parse(at) - REQUEST_RECEIPT_LIFETIME_MS;
  const live = (held ?? []).filter(receipt => receipt.id !== stamp.id && Date.parse(receipt.at) >= horizon);
  live.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return [{ id: stamp.id, key: stamp.key, at }, ...live].slice(0, max);
}

/** An id already used for a different request (or by a different caller): refused, and it says nothing of the first. */
export class RequestIdReusedError extends Error {
  override readonly name = 'RequestIdReusedError';
  constructor() {
    super('that request id was already used for a different request; send a new id for a new answer');
  }
}

/**
 * Raised from INSIDE the write that would have applied a request whose receipt the board already holds: another
 * arrival (this process or another) applied it between the check and the write, so this one must not. It carries the
 * receipt so the caller answers it as a replay (the same key) or a reuse (another key), never as a second apply.
 */
export class RequestAlreadyAppliedError extends Error {
  override readonly name = 'RequestAlreadyAppliedError';
  constructor(readonly receipt: RequestReceipt) {
    super('that request was already applied');
  }
}

/**
 * The mutation with its receipt written into the SAME ledger it commits. A mutation that changed nothing, or was
 * refused, applied nothing and so keeps no receipt.
 */
export function stampMutation(mutation: AgendaMutation, stamp: RequestStamp, at: string): AgendaMutation {
  if (!mutation.ok || !mutation.changed) return mutation;
  const ledger: AgendaLedger = { ...mutation.ledger, requests: withReceipt(mutation.ledger.requests, stamp, at) };
  return { ...mutation, ledger };
}

/**
 * Run INSIDE the write, before anything is applied: refuses a request whose live receipt the board already holds (the
 * check before the write read the board earlier, so another arrival may have applied it since).
 */
export function refuseAppliedRequest(current: AgendaLedger | null, stamp: RequestStamp, at: string): void {
  const held = receiptFor(current?.requests, stamp.id, at);
  if (held !== undefined) throw new RequestAlreadyAppliedError(held);
}

/**
 * The fingerprint of a request: what was asked of which board by whom, in the one canonical spelling, hashed. A
 * resend of the same request has the same key whatever order its client wrote the keys in; any other body or caller
 * has another. `undefined` for a value with no canonical spelling (never a parsed request body).
 */
export function requestKey(parts: unknown): string | undefined {
  const canonical = canonicalJson(parts);
  return canonical.ok ? createHash('sha256').update(canonical.text).digest('hex') : undefined;
}

/**
 * The receipts a ledger (or an outbox) document holds: `undefined` when it holds none, `null` when what it holds is not
 * receipts. A repeated id keeps its first (newest) receipt.
 */
export function parseRequestReceipts(raw: unknown): RequestReceipts | undefined | null {
  const parsed = RequestReceiptsSchema.safeParse(raw ?? []);
  if (!parsed.success) return null;
  const seen = new Set<string>();
  const unique = parsed.data.filter(receipt => !seen.has(receipt.id) && seen.add(receipt.id) !== undefined);
  return unique.length === 0 ? undefined : unique;
}
