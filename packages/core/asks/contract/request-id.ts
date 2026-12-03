import { z } from 'zod';

/**
 * The idempotency id a human's agenda answer carries. The client mints it ONCE per answer and sends the same id on every
 * resend, so the daemon can tell a resend from a second answer (docs/agenda.md § One answer, once).
 */
export const REQUEST_ID_HEADER = 'x-fy-request-id';

/** What an id may be: a client's uuid or token, short, and nothing that is a place to keep a document. */
export const RequestIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_.:-]{1,128}$/u, 'a request id is 1 to 128 letters, digits, and _ . : -');

/** The two refusals this id has, as the wire spells them. */
export const MISSING_REQUEST_ID = 'missing_request_id';
export const REQUEST_ID_REUSED = 'request_id_reused';
