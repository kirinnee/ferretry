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

/**
 * The request an owner verb is applied for, as the agenda route reached it: the client's id, and WHO sent it — the
 * authenticated caller (a paired device's holder, or the host, with the credential's own name), decided from the
 * connection and never from a header. The caller is part of what an id is fingerprinted with, so another caller
 * presenting the same id is refused, never replayed to.
 */
export const RequestCallSchema = z.strictObject({ id: RequestIdSchema, by: z.string().min(1).max(256) });
export type RequestCall = z.infer<typeof RequestCallSchema>;

/** The part of an authenticated credential that names WHO it is: what `AuthenticatedCredential` says, and no secret. */
export type RequestCredential =
  | { readonly tokenClass: 'admin' | 'warden' }
  | { readonly tokenClass: 'connector'; readonly grant: string }
  | { readonly tokenClass: 'ferret'; readonly ferret: string }
  | { readonly tokenClass: 'device'; readonly principal: { readonly holder: unknown } };

/**
 * WHO sent a request, decided from the credential the connection proved and from nothing a client can move. A paired
 * device is its holder, a connector is its grant, a ferret is the ferret its own token names, and the host's own admin
 * token is ONE identity — the `x-ferretry-client` and session headers that tell `fy` from the app (or name a ferret
 * behind the admin token) are attribution, not identity, so changing them never changes who an id belongs to.
 * Every route that fingerprints a request by its caller (an answer, Send now, a machine answer) uses this one name.
 */
export function requestPrincipal(credential: RequestCredential | undefined): string {
  switch (credential?.tokenClass) {
    case undefined:
    case 'admin':
      return 'host';
    case 'warden':
      return 'warden';
    case 'device':
      return `device:${String(credential.principal.holder)}`;
    case 'connector':
      return `connector:${credential.grant}`;
    case 'ferret':
      return `ferret:${credential.ferret}`;
  }
}
