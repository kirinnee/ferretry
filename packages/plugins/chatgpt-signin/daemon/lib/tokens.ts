import { PLAN_SCOPE } from '../../contract/index.ts';

/** What the token endpoint returned, kept as plain values: it is sealed or minted the moment it is read. */
interface TokenSet {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly idToken?: string;
  readonly expiresInSeconds: number;
  readonly scopes: readonly string[];
  readonly planUsage: boolean;
}

export type TokenParse =
  | { readonly ok: true; readonly tokens: TokenSet }
  | { readonly ok: false; readonly sentence: string };

const MAX_EXPIRES_IN = 24 * 3600;

/**
 * The token response (OpenAI, Token reference): `access_token`, `refresh_token`, `id_token`, `token_type`, `expires_in`,
 * `scope`. The access token, refresh token and expiry must all be there: the three are replaced TOGETHER or not at all.
 * `previousScopes` is kept when a refresh omits `scope` (it retains the grant).
 */
export function parseTokenResponse(text: string, previousScopes: readonly string[] = []): TokenParse {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, sentence: 'OpenAI’s token answer could not be read.' };
  }
  if (typeof value !== 'object' || value === null)
    return { ok: false, sentence: 'OpenAI’s token answer could not be read.' };
  const body = value as Record<string, unknown>;
  const access = body.access_token;
  const refresh = body.refresh_token;
  const expires = body.expires_in;
  if (typeof access !== 'string' || access === '' || typeof refresh !== 'string' || refresh === '')
    return { ok: false, sentence: 'OpenAI’s token answer was missing a token, so nothing was replaced.' };
  if (typeof expires !== 'number' || !Number.isFinite(expires) || expires <= 0 || expires > MAX_EXPIRES_IN)
    return { ok: false, sentence: 'OpenAI’s token answer had no usable expiry, so nothing was replaced.' };
  const scopeText = typeof body.scope === 'string' ? body.scope : undefined;
  const scopes = scopeText === undefined ? [...previousScopes] : scopeText.split(/\s+/u).filter(item => item !== '');
  const idToken = typeof body.id_token === 'string' && body.id_token !== '' ? body.id_token : undefined;
  return {
    ok: true,
    tokens: {
      accessToken: access,
      refreshToken: refresh,
      ...(idToken === undefined ? {} : { idToken }),
      expiresInSeconds: expires,
      scopes,
      planUsage: scopes.includes(PLAN_SCOPE),
    },
  };
}

/** The machine-readable code of an error body: `{error: "invalid_grant"}`, `{error: {code}}` or `{code}`; never the text. */
export function errorCode(text: string): string | undefined {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null) return undefined;
    const body = value as Record<string, unknown>;
    const error = body.error;
    if (typeof error === 'string') return clean(error);
    if (typeof error === 'object' && error !== null) {
      const inner = error as Record<string, unknown>;
      const code = inner.code ?? inner.type;
      return typeof code === 'string' ? clean(code) : undefined;
    }
    return typeof body.code === 'string' ? clean(body.code) : undefined;
  } catch {
    return undefined;
  }
}

/** A code is a short token of letters, digits and `_-.`; anything else is not a code and is dropped. */
const clean = (code: string): string | undefined => (/^[A-Za-z0-9_.-]{1,80}$/u.test(code) ? code : undefined);
