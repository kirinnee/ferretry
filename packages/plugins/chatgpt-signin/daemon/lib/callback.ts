import { DYNAMIC_CLIENT_ID, REDIRECT_HOST, REDIRECT_PATH } from '../../contract/index.ts';

/** What the pending attempt expects of the address the person pastes back. */
export interface PendingCallback {
  readonly state: string;
  readonly redirectUri: string;
  /** The issued client id of a returning registration; absent for a new one. */
  readonly clientId?: string;
}

export type CallbackOutcome =
  | { readonly ok: true; readonly code: string; readonly clientId: string }
  | { readonly ok: false; readonly sentence: string; readonly final: boolean };

const refuse = (sentence: string, final = false): CallbackOutcome => ({ ok: false, sentence, final });

/**
 * Reads the address the browser failed to load (OpenAI, Registration and sign-in §3). Order: it must be OUR callback
 * address, STATE is checked first (a mismatch consumes nothing), then an OAuth `error`, then the code, then the client id.
 * A sentence never quotes the address (it carries a code).
 */
export function readCallback(pasted: string, pending: PendingCallback): CallbackOutcome {
  let url: URL;
  try {
    url = new URL(pasted.trim());
  } catch {
    return refuse(
      'That is not a web address. Copy the whole address of the page that failed to load and paste it here.',
    );
  }
  const expected = new URL(pending.redirectUri);
  if (
    url.protocol !== 'http:' ||
    url.hostname !== REDIRECT_HOST ||
    url.port !== expected.port ||
    url.pathname !== REDIRECT_PATH ||
    url.username !== '' ||
    url.password !== ''
  )
    return refuse(
      'That address is not this sign-in’s return address (it should start with http://127.0.0.1 and end in /auth/callback). Copy the address of the page that failed to load after you approved.',
    );
  const query = url.searchParams;
  if (query.get('state') !== pending.state)
    return refuse('That address belongs to a different sign-in attempt. Start again and use the newest link.');
  const error = query.get('error');
  if (error !== null && error !== '')
    return refuse(
      error === 'access_denied'
        ? 'ChatGPT was not connected: the request was declined. Nothing was saved.'
        : 'ChatGPT was not connected: the sign-in did not complete. Nothing was saved.',
      true,
    );
  const code = query.get('code');
  if (code === null || code === '') return refuse('That address has no sign-in code in it. Copy the whole address.');
  const issued = query.get('client_id');
  if (pending.clientId !== undefined) {
    // Reauthorization may omit the client id; if it names a different one, reject rather than replace the registration.
    if (issued !== null && issued !== '' && issued !== pending.clientId)
      return refuse(
        'The sign-in came back for a different ChatGPT registration than this login’s. Nothing was changed.',
        true,
      );
    return { ok: true, code, clientId: pending.clientId };
  }
  if (issued === null || issued === '' || issued === DYNAMIC_CLIENT_ID)
    return refuse(
      'OpenAI did not return a client id for this registration, so the sign-in is incomplete. Start again.',
      true,
    );
  return { ok: true, code, clientId: issued };
}
