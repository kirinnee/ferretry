import {
  AGENT_NAME,
  AUTHORIZE_URL,
  DYNAMIC_CLIENT_ID,
  REDIRECT_HOST,
  REDIRECT_PATH,
  REDIRECT_PORT_RANGE,
  RESOURCE,
  SCOPE,
} from '../../contract/index.ts';

/** `http://127.0.0.1:<port>/auth/callback`: the scheme, host and path are fixed, only the port varies. Never `localhost`. */
export const redirectUri = (port: number): string => `http://${REDIRECT_HOST}:${port}${REDIRECT_PATH}`;

/** A port in the ephemeral range from one random 16-bit value: the same port for the authorize request and the exchange. */
export const redirectPort = (random16: number): number => {
  const { min, max } = REDIRECT_PORT_RANGE;
  return min + (random16 % (max - min + 1));
};

export interface AuthorizeParams {
  /** The issued client id of a returning registration; absent for a new one (`dynamic_agent_client` is sent). */
  readonly clientId?: string;
  readonly hostId: string;
  readonly redirectUri: string;
  readonly state: string;
  readonly nonce: string;
  readonly challenge: string;
  /** A retained ID token of this account's last sign-in: sent ONLY here, to the OpenAI authorization endpoint. */
  readonly idTokenHint?: string;
  readonly loginHint?: string;
}

/**
 * The authorization request, as OpenAI documents it. A NEW registration sends `dynamic_agent_client` and
 * `agent_name_hint`; a returning one sends its saved issued client id and NO `agent_name_hint`. Every value is encoded.
 * The result can carry an ID token hint, so it is shown to the person and kept nowhere (never logged or audited).
 */
export function buildAuthorizeUrl(params: AuthorizeParams): string {
  const query = new URLSearchParams();
  const returning = params.clientId !== undefined;
  query.set('client_id', returning ? (params.clientId as string) : DYNAMIC_CLIENT_ID);
  if (!returning) query.set('agent_name_hint', AGENT_NAME);
  query.set('ext_agent_host_id', params.hostId);
  if (params.idTokenHint !== undefined) query.set('id_token_hint', params.idTokenHint);
  if (params.loginHint !== undefined) query.set('login_hint', params.loginHint);
  query.set('response_type', 'code');
  query.set('redirect_uri', params.redirectUri);
  query.set('scope', SCOPE);
  query.set('resource', RESOURCE);
  query.set('state', params.state);
  query.set('nonce', params.nonce);
  query.set('code_challenge_method', 'S256');
  query.set('code_challenge', params.challenge);
  return `${AUTHORIZE_URL}?${query.toString()}`;
}
