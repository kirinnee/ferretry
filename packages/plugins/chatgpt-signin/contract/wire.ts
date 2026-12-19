import { z } from 'zod';
import { ACCESS_TOKEN_VARIABLE, LoginNameSchema, USAGE_URL } from './constants.ts';

// ─── the wire of the routes (no field can hold a token) ───────────────────────────────────────────────────────────

export const SignInStartSchema = z.strictObject({ login: LoginNameSchema });
export const SignInFlowAnswerSchema = z.strictObject({
  flowId: z.string().min(1).max(64),
  /** The page the person opens. It carries a PKCE challenge and a state, nothing secret. */
  url: z.string().max(4_000),
  /** The host that link opens, for the sheet to name. */
  host: z.string().max(100),
  expiresAt: z.string().max(40),
  sentence: z.string().max(600),
});
export const SignInPasteSchema = z.strictObject({ address: z.string().min(1).max(8_192) });
export const SignInStateSchema = z.strictObject({
  flowId: z.string().min(1).max(64),
  login: LoginNameSchema,
  state: z.enum(['awaiting-address', 'exchanging', 'done', 'failed', 'cancelled', 'expired']),
  sentence: z.string().max(600),
  /** Only when `done`: whether plan usage is on. */
  planUsage: z.boolean().optional(),
});
export type SignInState = z.infer<typeof SignInStateSchema>;

export const LoginStatusAnswerSchema = z.strictObject({
  login: LoginNameSchema,
  state: z.enum(['signed-in', 'signed-out', 'not-registered']),
  sentence: z.string().max(600),
  email: z.string().max(320).optional(),
  planUsage: z.boolean().optional(),
  expiresAt: z.string().max(40).optional(),
  firstSignIn: z.boolean().optional(),
  limitReached: z.boolean().optional(),
  manageUsageUrl: z.literal(USAGE_URL),
});
export type LoginStatusAnswer = z.infer<typeof LoginStatusAnswerSchema>;

export const SignOutAnswerSchema = z.strictObject({
  login: LoginNameSchema,
  /** Whether OpenAI confirmed the revocation. */
  revoked: z.boolean(),
  sentence: z.string().max(600),
});

// ─── the one exception (docs/secrets.md): a running ferret asks for its renewed access token ──────────────────────

export const CHATGPT_TOKEN_CODES = {
  notThisFerret: 'not_this_ferret',
  notThisFerretsLogin: 'not_this_ferrets_login',
  needsSignIn: 'needs_sign_in',
  tooManyRequests: 'too_many_requests',
} as const;
export const CHATGPT_TOKEN_BODY_BYTES = 1_024;
export const RenewRequestSchema = z.strictObject({ variable: z.literal(ACCESS_TOKEN_VARIABLE) });
/** The answer is the access token itself, to the ferret itself: the sanctioned exception. Everything else here has no such field. */
export const RenewAnswerSchema = z.strictObject({
  variable: z.literal(ACCESS_TOKEN_VARIABLE),
  token: z
    .string()
    .min(1)
    .max(16 * 1024),
  expiresAt: z.string().max(40),
});
export type RenewAnswer = z.infer<typeof RenewAnswerSchema>;

/** The route a ferret's agent calls (`fy acp`): its path, so client and server cannot drift apart. */
export const renewPath = (ferretId: string): string => `/v1/ferrets/${encodeURIComponent(ferretId)}/chatgpt/token`;
