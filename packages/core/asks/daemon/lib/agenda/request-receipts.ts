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
 * BOUND. The last {@link MAX_REQUEST_RECEIPTS} per ferret, none older than {@link REQUEST_RECEIPT_LIFETIME_MS}. A
 * human answers a few times a day, so the count is a ceiling a board does not reach, and the age keeps the document
 * (rewritten on every change) small. A resend older than the age is answered like any new answer: the first-answer
 * guard still holds it while the answer is with the ferret.
 */
export const MAX_REQUEST_RECEIPTS = 512;
export const REQUEST_RECEIPT_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

const RequestReceiptsSchema = z.record(
  RequestIdSchema,
  z.strictObject({ key: z.string().regex(/^[0-9a-f]{64}$/u), at: z.iso.datetime() }),
);

export type RequestReceipts = z.infer<typeof RequestReceiptsSchema>;
export type RequestReceipt = RequestReceipts[string];

/** What a call to apply under: the client's id, and the fingerprint of the request and its caller. */
export interface RequestStamp {
  readonly id: string;
  readonly key: string;
}

/**
 * The receipts as the ledger now holds them, with this one added, the expired dropped and the oldest past the count
 * dropped. Pure.
 */
export function withReceipt(held: RequestReceipts | undefined, stamp: RequestStamp, at: string): RequestReceipts {
  const horizon = Date.parse(at) - REQUEST_RECEIPT_LIFETIME_MS;
  const live = Object.entries({ ...held, [stamp.id]: { key: stamp.key, at } }).filter(
    ([id, receipt]) => id === stamp.id || Date.parse(receipt.at) >= horizon,
  );
  // The newest first, so the cut keeps the latest; the one just written is always the newest.
  live.sort(([, a], [, b]) => Date.parse(b.at) - Date.parse(a.at));
  return Object.fromEntries(live.slice(0, MAX_REQUEST_RECEIPTS));
}

/**
 * The mutation with its receipt written into the SAME ledger it commits. A mutation that changed nothing, or was
 * refused, applied nothing and so keeps no receipt; a ledger that already holds this id keeps the first one.
 */
export function stampMutation(mutation: AgendaMutation, stamp: RequestStamp, at: string): AgendaMutation {
  if (!mutation.ok || !mutation.changed || mutation.ledger.requests?.[stamp.id] !== undefined) return mutation;
  const ledger: AgendaLedger = { ...mutation.ledger, requests: withReceipt(mutation.ledger.requests, stamp, at) };
  return { ...mutation, ledger };
}

/** An id already used for a different request (or by a different caller): refused, and it says nothing of the first. */
export class RequestIdReusedError extends Error {
  override readonly name = 'RequestIdReusedError';
  constructor() {
    super('that request id was already used for a different request; send a new id for a new answer');
  }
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

/** The receipts a ledger document holds: `undefined` when it holds none, `null` when what it holds is not receipts. */
export function parseRequestReceipts(raw: unknown): RequestReceipts | undefined | null {
  const parsed = RequestReceiptsSchema.safeParse(raw ?? {});
  if (!parsed.success) return null;
  return Object.keys(parsed.data).length === 0 ? undefined : parsed.data;
}
