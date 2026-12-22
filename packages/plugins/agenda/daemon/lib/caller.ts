/** The header a client's one-per-call request id rides in (the kernel's exactly-once routes read the same one). */
export const REQUEST_ID_HEADER = 'x-fy-request-id';
/** The two refusals a request id has, as the wire spells them (the kernel says them first on an `idempotent` route). */
export const MISSING_REQUEST_ID = 'missing_request_id';
export const REQUEST_ID_REUSED = 'request_id_reused';

/** The part of an authenticated credential that names WHO it is, and no secret. */
export type CallerCredential =
  | { readonly tokenClass: 'admin' | 'warden' }
  | { readonly tokenClass: 'connector'; readonly grant: string }
  | { readonly tokenClass: 'ferret'; readonly ferret: string }
  | { readonly tokenClass: 'device'; readonly principal: { readonly holder: unknown } };

/**
 * WHO sent a request, decided from the credential the connection proved and from nothing a client can move: the host's admin
 * token is ONE identity, a paired device is its holder, a connector is its grant, a ferret is the ferret its token names.
 * Asks v2 reads `host` and `device:<holder>` as the owner.
 */
export function requestPrincipal(credential: CallerCredential | undefined): string {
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
// preflight smoke
