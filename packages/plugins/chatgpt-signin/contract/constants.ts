import { z } from 'zod';

/**
 * Sign in with ChatGPT (docs/chatgpt-sign-in.md): Ferretry's OWN OAuth client for OpenAI's documented open-source
 * "ChatGPT plan usage" flow. Every constant below is a fact of that document; change one only with the document.
 * NEVER the Codex CLI's sign-in, its client id or its `auth.json`.
 */
export const CHATGPT_SIGNIN = 'chatgpt-signin';
/** The login kind key this plugin fills (`logins:chatgpt`). */
export const CHATGPT_LOGIN_KIND = 'chatgpt';

/** `agent_name_hint`: the app's actual name, used consistently across installations. */
export const AGENT_NAME = 'Ferretry';
/** First-time registration entrypoint; never the client id to save or exchange with. */
export const DYNAMIC_CLIENT_ID = 'dynamic_agent_client';

export const ISSUER = 'https://auth.openai.com';
export const DISCOVERY_URL = `${ISSUER}/.well-known/openid-configuration`;
export const AUTHORIZE_URL = `${ISSUER}/api/accounts/authorize`;
export const TOKEN_URL = `${ISSUER}/api/accounts/oauth/token`;
export const JWKS_URL = `${ISSUER}/.well-known/jwks.json`;
/** The revocation endpoint is read from discovery; this is only the address it is checked against (same host and origin). */
export const REVOCATION_URL = `${ISSUER}/api/accounts/oauth/revoke`;
export const AUTH_HOST = 'auth.openai.com';
export const API_HOST = 'api.openai.com';

export const RESOURCE = 'https://api.openai.com/v1';
export const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
export const SCOPES = ['openid', 'profile', 'email', 'offline_access', 'resource.invoke', PLAN_SCOPE] as const;
export const SCOPE = SCOPES.join(' ');

/** 127.0.0.1, never `localhost`; only the PORT may vary (OpenAI). Nothing listens on it: the person pastes the failed page's address. */
export const REDIRECT_HOST = '127.0.0.1';
export const REDIRECT_PATH = '/auth/callback';
/** Not 1455 (the Codex CLI listens there): a random port in the ephemeral range, per attempt. */
export const REDIRECT_PORT_RANGE = { min: 49_152, max: 65_535 } as const;

export const USAGE_URL = 'https://chatgpt.com/settings/usage';

/** The one variable a spend hands over, and where the agent's provider adapter reads its key. */
export const ACCESS_TOKEN_VARIABLE = 'OPENAI_API_KEY';

/** Refresh this long before the access token expires, so no request starts with a token about to lapse. */
export const REFRESH_MARGIN_MS = 5 * 60_000;
/** A sign-in attempt that is not finished in this long is dropped. */
export const FLOW_TTL_MS = 10 * 60_000;
/** The most sign-in attempts held at once (memory only). */
export const MAX_FLOWS = 16;
/** Per-ferret budget of the renewal route (answers, refusals included). */
export const RENEW_BUDGET = { requests: 30, windowMs: 60_000 } as const;

/** Refresh answers after which the token set is unusable: clear it and sign in again with the issued client id. */
export const TERMINAL_REFRESH_ERRORS: readonly string[] = [
  'invalid_grant',
  'invalid_refresh_token',
  'token_expired',
  'refresh_token_expired',
  'refresh_token_invalidated',
  'refresh_token_reused',
];

// ─── names ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A Ferretry login's name (kebab). Only ever a key; never a token. */
export const LoginNameSchema = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u)
  .max(40);

/** The Vault secret the access token is minted under. One per login; the whole name is this plugin's `mintedSecrets` pattern. */
export const ACCESS_SECRET_PATTERN = 'CHATGPT_[A-Z0-9_]+_ACCESS';
export const accessSecretName = (login: string): string => `CHATGPT_${login.toUpperCase().replaceAll('-', '_')}_ACCESS`;
/** `${secret:NAME}`, the only form a value ever travels in. */
export const accessSecretReference = (login: string): string => `\${secret:${accessSecretName(login)}}`;
/** Names inside the sealed document. */
export const refreshSealName = (login: string): string => `refresh:${login}`;
export const idSealName = (login: string): string => `id:${login}`;
