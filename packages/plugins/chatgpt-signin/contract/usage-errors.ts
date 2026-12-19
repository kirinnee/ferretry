import { USAGE_URL } from './constants.ts';

/**
 * What to do about a structured Responses error of the ChatGPT-plan route (OpenAI, Errors and recovery). The sentence is
 * chosen here, one per code; the provider's own words are never repeated (they could echo a request).
 */
export type UsageErrorAction =
  /** Stop sending plan requests; point at the usage page. Do not retry, do not guess a reset time. */
  | 'pause'
  /** The person cannot use this route (policy or user); do not repeat the request or loop through OAuth. */
  | 'blocked'
  /** Temporary: keep credentials and retry later with bounded backoff. */
  | 'retry-later'
  /** The request body is invalid for this route: do not retry the same body. */
  | 'fix-request'
  /** The credential was not accepted: refresh once, then ask the person to sign in again. */
  | 'renew-then-sign-in';

export interface UsageErrorAnswer {
  readonly action: UsageErrorAction;
  readonly sentence: string;
  /** Whether the usage page is the remedy. */
  readonly manageUsage: boolean;
}

const TABLE: Readonly<Record<string, UsageErrorAnswer>> = {
  subscription_sharing_usage_limit_exceeded: {
    action: 'pause',
    manageUsage: true,
    sentence: `Your ChatGPT plan has reached a usage limit (yours or one set for Ferretry). Review it at ${USAGE_URL}, then try again.`,
  },
  subscription_sharing_user_not_eligible: {
    action: 'blocked',
    manageUsage: false,
    sentence:
      'ChatGPT plan usage is not available for this account, workspace or policy. Use an API key login for this runtime instead.',
  },
  subscription_sharing_usage_unavailable: {
    action: 'retry-later',
    manageUsage: false,
    sentence:
      'OpenAI could not check your ChatGPT plan usage just now. Ferretry will keep the sign-in; try again in a moment.',
  },
  subscription_sharing_user_unavailable: {
    action: 'retry-later',
    manageUsage: false,
    sentence:
      'OpenAI could not look up your ChatGPT account just now. Ferretry will keep the sign-in; try again in a moment.',
  },
  subscription_sharing_unsupported_capability: {
    action: 'fix-request',
    manageUsage: false,
    sentence:
      'The ChatGPT plan route does not accept something in this request (a tool, an input or a setting). It was not retried.',
  },
  subscription_sharing_route_not_supported: {
    action: 'blocked',
    manageUsage: false,
    sentence: 'The ChatGPT plan route does not support that endpoint; only POST /v1/responses is used.',
  },
  subscription_sharing_invalid_user: {
    action: 'renew-then-sign-in',
    manageUsage: false,
    sentence:
      'OpenAI did not accept this ChatGPT sign-in. Ferretry will renew it once; if that fails, sign in with ChatGPT again.',
  },
  chatpass_v2_scope_not_authorized: {
    action: 'blocked',
    manageUsage: false,
    sentence:
      'This ChatGPT sign-in is not allowed to do that. Sign in with ChatGPT again so the plan permission is granted.',
  },
  chatpass_v2_invalid_authorization_context: {
    action: 'blocked',
    manageUsage: false,
    sentence: 'OpenAI did not accept the permission context of this ChatGPT sign-in. Sign in with ChatGPT again.',
  },
};

/** The plain answer for an `error.code` of the plan route, or `undefined` for a code that is not this route's. */
export const usageErrorAnswer = (code: string | undefined): UsageErrorAnswer | undefined =>
  code === undefined ? undefined : TABLE[code];

/** The one sentence for a code, or a generic one that still carries no provider text. */
export const usageErrorSentence = (code: string | undefined): string =>
  usageErrorAnswer(code)?.sentence ?? 'OpenAI refused this ChatGPT plan request. Nothing was changed; try again later.';

/** Whether a code means "plan usage is exhausted": the login's quota view shows it. */
export const isUsageLimit = (code: string | undefined): boolean => code === 'subscription_sharing_usage_limit_exceeded';
