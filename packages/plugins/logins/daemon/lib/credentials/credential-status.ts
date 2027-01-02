import { refreshStep } from './refresh-step.ts';

/**
 * A credential's STATUS and USAGE (docs/design/account-model.md §3.2 C5–C6, §8.1.2–§8.1.3,
 * §8.2.2–§8.2.3): whether the login works, needs renewing or needs a person, and how much of its two
 * rate-limit windows is spent.
 *
 * Both are per CREDENTIAL, never per runtime: one credential is one store and one rate-limit pool, so
 * thirty runtimes on one login are one status and one pair of bars.
 *
 * ## Four words, and "Checking" is not a resting state
 *
 * Exactly **Ready**, **Refresh due**, **Needs sign-in** and **Checking**. Checking means a check is in
 * flight RIGHT NOW (a Check now, or the usage pass reading this credential) and nothing else, because a
 * credential whose usage can never be read — an API key, a token without the usage scope, an endpoint
 * that is down — would otherwise sit on a spinner forever. So a locally valid credential nobody has
 * checked yet is **Ready**, with usage "unknown · not checked yet"; and a check that could not conclude
 * changes no word: the LAST KNOWN word stands, with its age, and `lastCheckInconclusive` says so.
 *
 * ## Claude (§8.1.2) and Codex (§8.2.2) are proved differently, and the difference is the point
 *
 * - **Claude** is proved by the free `GET /api/oauth/usage` read: a `200` or a confirmed Anthropic JSON
 *   `403` is acceptance (the `403` only means the token lacks `user:profile`). A rejection condemns the
 *   login only under the digest guard — the rejection must have been measured against THIS credential
 *   — and only for {@link CREDENTIAL_NEGATIVE_FRESH_MS}, so a person who signs in again elsewhere is
 *   never condemned by an old answer. An expired access token with a refresh token is **Refresh due**:
 *   Claude renews it itself on next use, and Ferretry does nothing.
 * - **Codex** cannot be proved by any read: its usage endpoint answers `200` on a stale token, so that
 *   answer is NEVER login evidence here. A Codex login is proved only by a refresh, and a refresh
 *   ROTATES its single-use token, so nothing here refreshes on a timer or on a read. The status is the
 *   local rule Codex itself applies — **Refresh due** when the access token's `exp` is within five
 *   minutes, or, with no readable `exp`, when `last_refresh` is older than eight days — plus what a
 *   refresh that happened anyway (the harness's own, or a person's explicit Check now) was observed to
 *   say: `refresh_token_expired` / `_reused` / `_invalidated` / `invalid_grant` / `401` is **Needs
 *   sign-in**; anything else is transient and judges nothing. A recorded failure is forgotten the
 *   moment the canonical file advances, because that means some refresh succeeded since.
 *
 * ## Usage is "unknown", never 0%
 *
 * A window is reported only when a source measured it. Passive sources are read first because they
 * cost nothing at all: Claude's statusLine (`fy statusline` writes `usage.json`) and the newest Codex
 * rollout `token_count` event. The active free read is used only when no passive reading is younger
 * than the usage pass's interval. A window with no measurement is `usedPercent` absent, which every
 * surface renders as "unknown".
 *
 * Pure decisions and one service over ports. No timer lives here: {@link CredentialStatusService.observe}
 * is what the EXISTING usage pass calls, and {@link CredentialStatusService.checkNow} is a person.
 */
import { secretReferencesIn } from '@ferretry/core-vault/contract';
import { dirname } from 'node:path';
import { z } from 'zod';
import { FLEET_HEALTH_FRESH_MS, type LocalCredentialReading } from '../shared/health.ts';
import {
  type CredentialMaterial,
  type CredentialShape,
  classifyShape,
  credentialShape,
  decodeJwtExpiry,
} from '../shared/identity.ts';
import { byHarness, type HarnessKind, isHarness, isKind } from '../shared/harness.ts';
import {
  type CodexRefreshFailure,
  classifyCodexRefreshFailure,
  type FleetTokenRefreshPort,
  SingleFlight,
} from './token-refresh.ts';
import {
  type FleetUsageWindow,
  type FleetCredentialSignal,
  type FleetUsageProbeResult,
  FleetUsageWindowSchema,
  type PassiveUsageRecord,
  rebasedPassiveUsage,
} from './usage.ts';
import type { CredentialStoreResolution, StoredCredentialResolution } from './credentials.ts';
import { type SeenWindow, seenWindowsOf } from './host-sign-in.ts';
import { type LoginEndedReason, RESTING_LABEL } from '../../../contract/index.ts';

const epochMilliseconds = z.number().int().nonnegative();

// ── The words ────────────────────────────────────────────────────────────────────────────────────

const CredentialStatusWordSchema = z.enum(['ready', 'refresh_due', 'needs_sign_in', 'checking']);
export type CredentialStatusWord = z.infer<typeof CredentialStatusWordSchema>;

/** The product's words, exactly (§2, §4.1 rule 7). Every surface renders these and no others. */
export const CREDENTIAL_STATUS_LABELS: Readonly<Record<CredentialStatusWord, string>> = {
  ready: 'Ready',
  refresh_due: 'Refresh due',
  needs_sign_in: 'Needs sign-in',
  checking: 'Checking',
};

/**
 * What a login kept in the person's own terminal (`store: host`) reads when its file proves it dead: the person signed
 * out of (or timed out of) Claude Code there, so "Needs sign-in" would not say what happened or where to fix it.
 */
const HOST_SIGNED_OUT_LABEL = 'Signed out — sign in again';

/** What a login that is a key reads when the key is not stored: there is nothing to sign in to. */
const KEY_MISSING_LABEL = 'Needs a key';

/**
 * The words a login's status is published with: the product's four, and the host login's and the key's own for a dead one.
 * `resting` is a Claude login whose access token ran out while it still holds its renewal token: it is not due for anything.
 */
export function credentialStatusLabel(word: CredentialStatusWord, store: string, resting = false): string {
  if (resting) return RESTING_LABEL;
  if (word !== 'needs_sign_in') return CREDENTIAL_STATUS_LABELS[word];
  return store === 'host'
    ? HOST_SIGNED_OUT_LABEL
    : store === 'environment'
      ? KEY_MISSING_LABEL
      : CREDENTIAL_STATUS_LABELS[word];
}

/**
 * WHY the word is what it is, as a closed set: the daemon publishes a code and each surface owns the
 * sentence. Never a provider message, never anything derived from credential material.
 */
const CredentialStatusReasonSchema = z.enum([
  // ready
  /** Claude: the free usage read answered for this token. */
  'provider_accepted',
  /** Claude: a confirmed Anthropic JSON `403` — accepted; only the usage is unreadable. */
  'usage_scope_unavailable',
  /** Claude: a statusLine reading arrived, which only an authenticated request produces (INFERRED). */
  'passive_usage_seen',
  /** Codex: the access token is current by Codex's own rule. */
  'access_current',
  /** Codex: a refresh was observed to succeed. */
  'refresh_accepted',
  /** The login is present and current locally, and nothing has read the provider yet. */
  'not_checked_yet',
  /** Codex signed in with an API key: no token to renew. */
  'api_key',
  /** `store: environment`: the environment authenticates it, so there is no login to check. */
  'from_environment',
  /** `store: host` Claude: the person's own terminal sign-in, which a ferret starts with and Ferretry never reads. */
  'host_terminal',
  /** The login could not be read just now (a locked keychain, a newer format). Nothing is condemned. */
  'credential_unreadable',
  // refresh_due
  /** The access token has expired and a refresh token can renew it. The harness renews on next use. */
  'access_expired_refreshable',
  /** Codex: the access token expires within five minutes. */
  'access_expiring',
  /** Codex: no readable expiry, and `last_refresh` is older than eight days. */
  'last_refresh_old',
  // needs_sign_in
  /** Nothing is signed in here: an empty slot, or a login that was signed out. */
  'not_signed_in',
  /** The access token expired and there is no refresh token. */
  'access_expired_no_refresh',
  /** Claude: the provider rejected this exact credential. */
  'provider_rejected',
  /** Codex: a refresh said the refresh token expired. */
  'refresh_expired',
  /** Codex: a refresh said the refresh token was spent elsewhere or withdrawn. */
  'refresh_revoked',
  /** Codex: a refresh was refused (`invalid_grant`, `401`). */
  'refresh_rejected',
  /** The store cannot be reached at all (a `host` Codex home that cannot be named). */
  'store_unreachable',
  /** `store: environment`: a `${secret:NAME}` the login names is not in the vault yet, so there is nothing to sign in with. */
  'secret_not_stored',
  // checking
  /** A check is running now. */
  'check_in_flight',
]);
export type CredentialStatusReason = z.infer<typeof CredentialStatusReasonSchema>;

// ── The memory a status needs ────────────────────────────────────────────────────────────────────

/** A conclusion some check reached, kept so an inconclusive check later shows it with its age. */
const CredentialConclusionSchema = z.strictObject({
  word: z.enum(['ready', 'needs_sign_in']),
  reason: CredentialStatusReasonSchema,
  at: epochMilliseconds,
  /** The local credential digest it was measured against: what stops it landing on a new login. */
  fingerprint: z.string().min(1).optional(),
});

/** A Codex refresh observed to fail permanently, and the file state it failed against. */
const CodexRefreshFailureRecordSchema = z.strictObject({
  failure: z.enum(['expired', 'revoked', 'rejected']),
  at: epochMilliseconds,
  /** The canonical file's `last_refresh` at the time. A later one means a refresh succeeded since. */
  lastRefreshAt: epochMilliseconds.optional(),
  /** The canonical file's digest at the time. A different one means the login was replaced. */
  fingerprint: z.string().min(1).optional(),
});
type CodexRefreshFailureRecord = z.infer<typeof CodexRefreshFailureRecordSchema>;

/** Where a usage reading came from. The first two are passive; the last two are the free reads. */
const CredentialUsageSourceSchema = z.enum(['claude-statusline', 'codex-rollout', 'anthropic-usage', 'codex-usage']);

const CredentialUsageReadingSchema = z.strictObject({
  source: CredentialUsageSourceSchema,
  at: epochMilliseconds,
  fiveHour: FleetUsageWindowSchema.optional(),
  weekly: FleetUsageWindowSchema.optional(),
});
export type CredentialUsageReading = z.infer<typeof CredentialUsageReadingSchema>;

/** Everything one credential's status is decided from beyond its local read. Small, and serialisable. */
const CredentialStatusHeadSchema = z.strictObject({
  conclusion: CredentialConclusionSchema.optional(),
  /** The newest check, conclusive or not. */
  lastCheck: z.strictObject({ at: epochMilliseconds, conclusive: z.boolean() }).optional(),
  codexFailure: CodexRefreshFailureRecordSchema.optional(),
  /** The newest active (free-read) usage measurement. Passive ones are read from their source. */
  activeUsage: CredentialUsageReadingSchema.optional(),
});
export type CredentialStatusHead = z.infer<typeof CredentialStatusHeadSchema>;

/** How long a NEGATIVE Claude conclusion stands. Positive ones only age; see the module note. */
export const CREDENTIAL_NEGATIVE_FRESH_MS = FLEET_HEALTH_FRESH_MS;

/** Codex's own rule: an access token this close to `exp` is refreshed at the next start. */
const CODEX_REFRESH_LEEWAY_MS = 5 * 60 * 1_000;

/** Codex's own rule when the access token carries no readable `exp`. */
export const CODEX_LAST_REFRESH_MAX_AGE_MS = 8 * 24 * 60 * 60 * 1_000;

// ── Codex's auth.json, reduced to facts ───────────────────────────────────────────────────────────

/** What a Codex `auth.json` says, with every token removed. */
export type CodexAuthFacts =
  | { readonly state: 'missing' }
  | { readonly state: 'unreadable' }
  | { readonly state: 'api_key' }
  | {
      readonly state: 'tokens';
      readonly hasAccess: boolean;
      readonly hasRefresh: boolean;
      readonly accessExpiresAt?: number;
      readonly lastRefreshAt?: number;
      /** From the id token's `https://api.openai.com/auth` claim `chatgpt_plan_type`. Display only. */
      readonly planType?: string;
      /** The id token's `email` claim, trimmed. Display only. */
      readonly email?: string;
    };

const asRecord = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;

const present = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

/**
 * What a Claude credential file says about its login having ENDED, with every token removed. Claude Code blanks both
 * tokens and writes `loginEnded` when the server answers `invalid_grant` / "Refresh token expired" (READ in Claude Code
 * 2.1.327; MEASURED on claude-4's file: `loginEnded: "time_limit"`, `refreshToken: ""`, `expiresAt: 0`).
 */
export type ClaudeAuthFacts =
  | { readonly state: 'none'; readonly planType?: ClaudePlan }
  | { readonly state: 'ended'; readonly reason: LoginEndedReason; readonly planType?: ClaudePlan };

/** OUR word for the size of a Claude plan: Pro, Max (5 times Pro) or Ultra (10 times Pro, called "Max 20x" before 30 October). */
export type ClaudePlan = 'pro' | 'max' | 'ultra';

/**
 * The plan a Claude credential names (`subscriptionType`, `rateLimitTier`), turned into OUR word; the raw words never go further.
 * A plan we cannot place (Team, Enterprise, a Max with no tier, a word not seen before) is `undefined`: "not known", never a guess.
 */
export function claudePlanOf(credential: Readonly<Record<string, unknown>>): ClaudePlan | undefined {
  const type = present(credential.subscriptionType) ? credential.subscriptionType.toLowerCase() : undefined;
  const tier = present(credential.rateLimitTier) ? credential.rateLimitTier.toLowerCase() : '';
  if (type === 'pro') return 'pro';
  if (type === 'ultra') return 'ultra';
  if (type !== 'max') return undefined;
  if (tier.includes('ultra') || tier.includes('20x')) return 'ultra';
  return tier.includes('5x') ? 'max' : undefined;
}

const LOGIN_ENDED_WORDS: ReadonlySet<string> = new Set(['time_limit', 'refresh_expired', 'revoked', 'rejected']);

/**
 * A Claude file's ended facts. Ended when the file says `loginEnded` (a word of the closed set; any other non-empty word
 * is read as `rejected`, a GUESS), or when it is the blanked shape: a refresh token that IS a string and is empty beside
 * an `expiresAt` of exactly 0 (a key that was never written is not that shape, so a login never signed in is not "ended").
 */
export function readClaudeAuthFacts(material: CredentialMaterial): ClaudeAuthFacts {
  if (material.outcome !== 'found') return { state: 'none' };
  let root: Readonly<Record<string, unknown>> | undefined;
  try {
    root = asRecord(JSON.parse(material.blob) as unknown);
  } catch {
    return { state: 'none' };
  }
  if (root === undefined) return { state: 'none' };
  const credential = asRecord(root.claudeAiOauth) ?? root;
  const plan = claudePlanOf(credential);
  const planType = plan === undefined ? {} : { planType: plan };
  const word = credential.loginEnded;
  if (present(word))
    return {
      state: 'ended',
      reason: LOGIN_ENDED_WORDS.has(word) ? (word as LoginEndedReason) : 'rejected',
      ...planType,
    };
  if (credential.refreshToken === '' && credential.expiresAt === 0)
    return { state: 'ended', reason: 'refresh_expired', ...planType };
  return { state: 'none', ...planType };
}

const OPENAI_AUTH_CLAIM = 'https://api.openai.com/auth';

/** An id token's claims. The signature is not checked: everything read from them is display only. */
function idTokenClaims(idToken: unknown): Readonly<Record<string, unknown>> | undefined {
  if (!present(idToken)) return undefined;
  const payload = idToken.split('.')[1];
  if (payload === undefined || payload.length === 0) return undefined;
  try {
    return asRecord(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as unknown);
  } catch {
    return undefined;
  }
}

/** The plan type out of an id token's claims. The signature is not checked; it is display only. */
export function codexPlanType(idToken: unknown): string | undefined {
  const claims = idTokenClaims(idToken);
  const nested = asRecord(claims?.[OPENAI_AUTH_CLAIM])?.chatgpt_plan_type;
  const flat = claims?.[`${OPENAI_AUTH_CLAIM}.chatgpt_plan_type`];
  const plan = nested ?? flat;
  return present(plan) ? plan : undefined;
}

/** The `email` claim of an id token, trimmed. The signature is not checked; it is display only. */
export function codexEmailClaim(idToken: unknown): string | undefined {
  const email = idTokenClaims(idToken)?.email;
  return typeof email === 'string' && email.trim().length > 0 ? email.trim() : undefined;
}

/**
 * Reduce Codex `auth.json` material to the facts the status needs. No token survives: expiry, the
 * `last_refresh` instant, presence flags, the plan word and the display email.
 */
export function readCodexAuthFacts(material: CredentialMaterial): CodexAuthFacts {
  if (material.outcome === 'absent') return { state: 'missing' };
  if (material.outcome === 'unreadable') return { state: 'unreadable' };
  let root: Readonly<Record<string, unknown>> | undefined;
  try {
    root = asRecord(JSON.parse(material.blob) as unknown);
  } catch {
    return { state: 'unreadable' };
  }
  if (root === undefined) return { state: 'unreadable' };
  const tokens = asRecord(root.tokens);
  if (tokens === undefined) return present(root.OPENAI_API_KEY) ? { state: 'api_key' } : { state: 'missing' };
  const accessExpiresAt = decodeJwtExpiry(tokens.access_token);
  const lastRefresh = typeof root.last_refresh === 'string' ? Date.parse(root.last_refresh) : Number.NaN;
  const planType = codexPlanType(tokens.id_token);
  const email = codexEmailClaim(tokens.id_token);
  return {
    state: 'tokens',
    hasAccess: present(tokens.access_token),
    hasRefresh: present(tokens.refresh_token),
    ...(accessExpiresAt === undefined ? {} : { accessExpiresAt }),
    ...(Number.isFinite(lastRefresh) && lastRefresh >= 0 ? { lastRefreshAt: Math.trunc(lastRefresh) } : {}),
    ...(planType === undefined ? {} : { planType }),
    ...(email === undefined ? {} : { email }),
  };
}

// ── One read of a store, reduced to what may be kept ─────────────────────────────────────────────

/**
 * Everything ONE read of a credential's store says, with no token and no clock in it: what may be kept
 * between reads of a store that has not changed. Derived facts and a truncated digest, never material
 * (docs/secrets.md). What it means at an instant is {@link localReadingAt}.
 */
export interface LocalCredentialFacts {
  readonly shape: CredentialShape;
  /** The truncated digest of the material these facts came from. Absent when nothing was found. */
  readonly fingerprint?: string;
  /** Codex only: its `auth.json`, as facts. */
  readonly codex?: CodexAuthFacts;
  /** Claude only: whether its credential file says the login ended. */
  readonly claude?: ClaudeAuthFacts;
}

/** The facts of a store that could not be read at all. Unreadable condemns nothing. */
const UNREADABLE_CREDENTIAL_FACTS: LocalCredentialFacts = {
  shape: { kind: 'decided', reading: { state: 'unreadable' } },
  codex: { state: 'unreadable' },
};

/** Claude's facts, carried only when the file says the login ended or names a plan we can place (else a healthy file adds nothing). */
function endedFacts(harness: HarnessKind, material: CredentialMaterial): { readonly claude?: ClaudeAuthFacts } {
  if (!isKind(harness, 'claude')) return {};
  const claude = readClaudeAuthFacts(material);
  return claude.state === 'ended' || claude.planType !== undefined ? { claude } : {};
}

/** A decided status with the plan of its file, when the file named one (display and the weight of the number only). */
const withPlan = (decided: CredentialStatus, planType: ClaudePlan | undefined): CredentialStatus =>
  planType === undefined || decided.planType !== undefined ? decided : { ...decided, planType };

/** One read's material as facts, given the digest the reader took of it. The material is not kept. */
export function localCredentialFacts(
  harness: HarnessKind,
  material: CredentialMaterial,
  fingerprint: string | undefined,
): LocalCredentialFacts {
  return {
    shape: credentialShape(harness, material),
    ...(fingerprint === undefined ? {} : { fingerprint }),
    ...(isKind(harness, 'codex') ? { codex: readCodexAuthFacts(material) } : {}),
    ...endedFacts(harness, material),
  };
}

/** The local reading these facts give at `now`: a kept `valid` still turns `refreshable` on time. */
export function localReadingAt(facts: LocalCredentialFacts, now: number): LocalCredentialReading {
  const reading = classifyShape(facts.shape, now);
  return {
    state: reading.state,
    ...(reading.expiresAt === undefined ? {} : { expiresAt: reading.expiresAt }),
    ...(facts.fingerprint === undefined ? {} : { fingerprint: facts.fingerprint }),
  };
}

// ── The decision ─────────────────────────────────────────────────────────────────────────────────

/** One credential's published status. */
const CredentialStatusSchema = z.strictObject({
  word: CredentialStatusWordSchema,
  reason: CredentialStatusReasonSchema,
  /** When the evidence behind the word was observed, when there is an instant to name. */
  since: epochMilliseconds.optional(),
  /** When the newest check finished. Absent means nothing has checked this credential yet. */
  lastCheckedAt: epochMilliseconds.optional(),
  /** The newest check could not conclude, and the word rests on older evidence (or none). */
  lastCheckInconclusive: z.boolean(),
  /** The plan the login is on, in OUR word (Codex: its id token's; Claude: pro, max or ultra from its file). Display, and the weight of the Status number. */
  planType: z.string().min(1).optional(),
  /**
   * Set when the LOGIN ENDED (its own file said so, or a Codex refresh was refused for good): why, as the closed set
   * Logins' health job keys its effects by. The wire status reason stays in its own closed set; this is the finer word.
   */
  ended: z.enum(['time_limit', 'refresh_expired', 'revoked', 'rejected']).optional(),
});
export type CredentialStatus = z.infer<typeof CredentialStatusSchema>;

const status = (
  word: CredentialStatusWord,
  reason: CredentialStatusReason,
  head: CredentialStatusHead,
  since?: number,
  planType?: string,
  ended?: LoginEndedReason,
): CredentialStatus => ({
  word,
  reason,
  ...(ended === undefined ? {} : { ended }),
  ...(since === undefined ? {} : { since }),
  ...(head.lastCheck === undefined ? {} : { lastCheckedAt: head.lastCheck.at }),
  lastCheckInconclusive: head.lastCheck !== undefined && !head.lastCheck.conclusive,
  ...(planType === undefined ? {} : { planType }),
});

/** The last known word, for a credential that could not be read just now. Never condemns. */
function lastKnown(head: CredentialStatusHead): CredentialStatus {
  return head.conclusion === undefined
    ? status('ready', 'credential_unreadable', head)
    : status(head.conclusion.word, head.conclusion.reason, head, head.conclusion.at);
}

export interface ClaudeStatusInput {
  readonly local: LocalCredentialReading;
  readonly head: CredentialStatusHead;
  /** The newest statusLine reading, when one exists. */
  readonly passive?: PassiveUsageRecord;
  readonly checking: boolean;
  readonly now: number;
  /** The file itself says the login ended: it outranks every other reading (a blanked file otherwise reads as never signed in). */
  readonly endedReason?: LoginEndedReason;
}

/** §8.1.2, in one ordered pass. Pure and total. */
export function decideClaudeStatus(input: ClaudeStatusInput): CredentialStatus {
  const { local, head } = input;
  if (input.checking) return status('checking', 'check_in_flight', head);
  if (input.endedReason !== undefined) {
    return status('needs_sign_in', 'refresh_expired', head, local.expiresAt, undefined, input.endedReason);
  }
  if (local.state === 'missing') {
    return local.expiresAt === undefined
      ? status('needs_sign_in', 'not_signed_in', head)
      : status('needs_sign_in', 'access_expired_no_refresh', head, local.expiresAt);
  }
  const conclusion = head.conclusion;
  // THE DIGEST GUARD: a rejection condemns only the credential it was measured against, and only
  // while it is fresh. A login replaced since, or one that is simply old news, is not condemned.
  const rejected =
    conclusion?.word === 'needs_sign_in' &&
    conclusion.fingerprint !== undefined &&
    conclusion.fingerprint === local.fingerprint &&
    input.now - conclusion.at <= CREDENTIAL_NEGATIVE_FRESH_MS;
  if (rejected) return status('needs_sign_in', conclusion.reason, head, conclusion.at);
  // Only after a fresh refusal of THIS sign-in has been looked for: a refused one is not "renews itself".
  if (local.state === 'refreshable') return status('refresh_due', 'access_expired_refreshable', head, local.expiresAt);
  if (local.state === 'unreadable') return lastKnown(head);
  const accepted = conclusion?.word === 'ready' ? conclusion : undefined;
  // A statusLine reading is acceptance evidence too: Claude only gets rate limits back from a request
  // the provider ANSWERED for this login (INFERRED). The newer of the two speaks.
  const passiveAt = input.passive?.at;
  if (passiveAt !== undefined && (accepted === undefined || passiveAt > accepted.at)) {
    return status('ready', 'passive_usage_seen', head, passiveAt);
  }
  if (accepted !== undefined) return status('ready', accepted.reason, head, accepted.at);
  return status('ready', 'not_checked_yet', head);
}

/**
 * A Claude login kept in the person's own terminal (`store: host`), judged by the SAME rule as every other Claude login
 * from the facts of its credential file. Only a login that is PROVABLY dead from that file is condemned: the ended shape,
 * or an access token past its expiry with no refresh token to renew it. Everything else (a live or renewable login, a file
 * that says nothing about an OAuth sign-in) keeps the host answer, since Claude Code renews its own login on its next start.
 */
export function decideHostClaudeStatus(local: LocalCredentialFacts, now: number): CredentialStatus {
  const decided = decideClaudeStatus({
    local: localReadingAt(local, now),
    head: {},
    checking: false,
    now,
    ...(local.claude?.state === 'ended' ? { endedReason: local.claude.reason } : {}),
  });
  return withPlan(
    decided.word === 'needs_sign_in' && decided.reason !== 'not_signed_in'
      ? decided
      : status('ready', 'host_terminal', {}),
    local.claude?.planType,
  );
}

export interface CodexStatusInput {
  readonly facts: CodexAuthFacts;
  /** The canonical file's digest now, so a failure recorded against another file does not stand. */
  readonly fingerprint?: string;
  readonly head: CredentialStatusHead;
  readonly checking: boolean;
  readonly now: number;
}

const FAILURE_REASON: Readonly<Record<CodexRefreshFailureRecord['failure'], CredentialStatusReason>> = {
  expired: 'refresh_expired',
  revoked: 'refresh_revoked',
  rejected: 'refresh_rejected',
};

const FAILURE_ENDED: Readonly<Record<CodexRefreshFailureRecord['failure'], LoginEndedReason>> = {
  expired: 'refresh_expired',
  revoked: 'revoked',
  rejected: 'rejected',
};

/** Whether the canonical file has moved on since a failure was recorded against it. */
function advancedSince(record: CodexRefreshFailureRecord, facts: CodexAuthFacts, fingerprint?: string): boolean {
  if (record.fingerprint !== undefined && fingerprint !== undefined && record.fingerprint !== fingerprint) return true;
  if (facts.state !== 'tokens' || facts.lastRefreshAt === undefined) return false;
  return record.lastRefreshAt === undefined || facts.lastRefreshAt > record.lastRefreshAt;
}

/** §8.2.2, in one ordered pass. Pure and total. No remote answer is ever an input here. */
export function decideCodexStatus(input: CodexStatusInput): CredentialStatus {
  const { facts, head, now } = input;
  if (input.checking) return status('checking', 'check_in_flight', head);
  if (facts.state === 'missing') return status('needs_sign_in', 'not_signed_in', head);
  // A Codex file that cannot be read or used is a login a ferret cannot start on, so it is never Ready: it is listed to sign in again.
  if (facts.state === 'unreadable') return status('needs_sign_in', 'credential_unreadable', head);
  if (facts.state === 'api_key') return status('ready', 'api_key', head);
  const plan = facts.planType;
  const failure = head.codexFailure;
  if (failure !== undefined && !advancedSince(failure, facts, input.fingerprint)) {
    return status(
      'needs_sign_in',
      FAILURE_REASON[failure.failure],
      head,
      failure.at,
      plan,
      FAILURE_ENDED[failure.failure],
    );
  }
  const expiring = facts.accessExpiresAt !== undefined && facts.accessExpiresAt <= now + CODEX_REFRESH_LEEWAY_MS;
  if (!facts.hasRefresh && (!facts.hasAccess || expiring)) {
    return facts.hasAccess
      ? status('needs_sign_in', 'access_expired_no_refresh', head, facts.accessExpiresAt, plan)
      : status('needs_sign_in', 'not_signed_in', head, undefined, plan);
  }
  if (!facts.hasAccess) return status('refresh_due', 'access_expired_refreshable', head, undefined, plan);
  if (expiring) return status('refresh_due', 'access_expiring', head, facts.accessExpiresAt, plan);
  if (
    facts.accessExpiresAt === undefined &&
    (facts.lastRefreshAt === undefined || now - facts.lastRefreshAt > CODEX_LAST_REFRESH_MAX_AGE_MS)
  ) {
    return status('refresh_due', 'last_refresh_old', head, facts.lastRefreshAt, plan);
  }
  const accepted = head.conclusion?.reason === 'refresh_accepted' ? head.conclusion : undefined;
  if (accepted !== undefined) return status('ready', 'refresh_accepted', head, accepted.at, plan);
  return status('ready', 'access_current', head, facts.lastRefreshAt, plan);
}

/**
 * A credential with no login to read: the environment authenticates it, or its store cannot be reached.
 *
 * An environment login is Ready only when every secret it names (`${secret:NAME}`) is stored. `held` is the vault's NAMES
 * (never a value); a name it does not hold is a login nobody has signed in with yet, so it is Needs sign-in, not Ready.
 * `held` undefined (the vault cannot be listed, or no vault is wired) judges nothing: the answer is the old one.
 */
export function decideStorelessStatus(
  resolution: CredentialStoreResolution,
  held?: ReadonlySet<string>,
): CredentialStatus {
  // A login kept in the terminal's own folder launches without being read (as in v4), so it is not "unreachable". (A Codex
  // one whose file is missing or irregular is refused at the start, where the kernel looks; this status never opens it.)
  if (resolution.store === 'host') return status('ready', 'host_terminal', {});
  if (resolution.store !== 'environment') return status('needs_sign_in', 'store_unreachable', {});
  if (held !== undefined) {
    const named = new Set(Object.values(resolution.env).flatMap(value => secretReferencesIn(value)));
    for (const name of named) if (!held.has(name)) return status('needs_sign_in', 'secret_not_stored', {});
  }
  return status('ready', 'from_environment', {});
}

// ── Folding what a check learned into the head ───────────────────────────────────────────────────

/**
 * Fold one Claude usage read's credential signal into the head. Only `accepted`, `scope_unavailable`
 * and `rejected` conclude; every other signal is an inconclusive check that leaves the conclusion.
 */
export function foldClaudeSignal(
  head: CredentialStatusHead,
  signal: FleetCredentialSignal | undefined,
  at: number,
  fingerprint: string | undefined,
): CredentialStatusHead {
  const word =
    signal === 'accepted' || signal === 'scope_unavailable'
      ? 'ready'
      : signal === 'rejected'
        ? 'needs_sign_in'
        : undefined;
  if (word === undefined) return { ...head, lastCheck: { at, conclusive: false } };
  const reason: CredentialStatusReason =
    signal === 'accepted'
      ? 'provider_accepted'
      : signal === 'scope_unavailable'
        ? 'usage_scope_unavailable'
        : 'provider_rejected';
  return {
    ...head,
    conclusion: { word, reason, at, ...(fingerprint === undefined ? {} : { fingerprint }) },
    lastCheck: { at, conclusive: true },
  };
}

/** What a Codex refresh came to, judged from the file before and after and the words it said. */
export type CodexRefreshObservation =
  | { readonly kind: 'advanced' }
  | { readonly kind: 'failed'; readonly failure: CodexRefreshFailure }
  | { readonly kind: 'not_run' };

/** Fold one observed Codex refresh into the head. A transient failure judges nothing. */
export function foldCodexRefresh(
  head: CredentialStatusHead,
  observation: CodexRefreshObservation,
  at: number,
  after: { readonly facts: CodexAuthFacts; readonly fingerprint?: string },
): CredentialStatusHead {
  if (observation.kind === 'advanced') {
    const { codexFailure: _cleared, ...rest } = head;
    return {
      ...rest,
      conclusion: { word: 'ready', reason: 'refresh_accepted', at },
      lastCheck: { at, conclusive: true },
    };
  }
  if (observation.kind === 'failed' && observation.failure !== 'transient') {
    const lastRefreshAt = after.facts.state === 'tokens' ? after.facts.lastRefreshAt : undefined;
    return {
      ...head,
      codexFailure: {
        failure: observation.failure,
        at,
        ...(lastRefreshAt === undefined ? {} : { lastRefreshAt }),
        ...(after.fingerprint === undefined ? {} : { fingerprint: after.fingerprint }),
      },
      lastCheck: { at, conclusive: true },
    };
  }
  return { ...head, lastCheck: { at, conclusive: false } };
}

/**
 * What one renewal came to, closed: `advanced` (the file moved), `unchanged` (the harness ran and judged nothing due, or the
 * call joined another refresh), `refused` (the provider refused the refresh token), `unavailable` (the harness could not be run),
 * `not_owned` (the resolved store is not available and owned by Ferretry).
 */
export type RenewOutcome = 'advanced' | 'unchanged' | 'refused' | 'unavailable' | 'not_owned';

/** One observed Codex refresh as a {@link RenewOutcome}. A transient failure is a refresh that ran and moved nothing. */
function renewOutcomeOf(observation: CodexRefreshObservation): RenewOutcome {
  if (observation.kind === 'advanced') return 'advanced';
  if (observation.kind === 'not_run') return 'unavailable';
  return observation.failure === 'transient' ? 'unchanged' : 'refused';
}

/** Whether the canonical file moved between two reads: a newer `last_refresh` or another digest. */
export function codexFileAdvanced(
  before: { readonly facts: CodexAuthFacts; readonly fingerprint?: string },
  after: { readonly facts: CodexAuthFacts; readonly fingerprint?: string },
): boolean {
  if (before.fingerprint !== undefined && after.fingerprint !== undefined && before.fingerprint !== after.fingerprint) {
    return after.facts.state === 'tokens';
  }
  const was = before.facts.state === 'tokens' ? before.facts.lastRefreshAt : undefined;
  const now = after.facts.state === 'tokens' ? after.facts.lastRefreshAt : undefined;
  return now !== undefined && (was === undefined || now > was);
}

// ── Usage ────────────────────────────────────────────────────────────────────────────────────────

/** One credential's two windows. A window with no `usedPercent` is UNKNOWN, never 0%. */
const CredentialUsageSchema = z.strictObject({
  fiveHour: FleetUsageWindowSchema,
  weekly: FleetUsageWindowSchema,
  source: CredentialUsageSourceSchema.optional(),
  /** When the reading was taken. Absent means nothing has measured this credential yet. */
  at: epochMilliseconds.optional(),
});
export type CredentialUsage = z.infer<typeof CredentialUsageSchema>;

const hasSignal = (reading: CredentialUsageReading | undefined): reading is CredentialUsageReading =>
  reading !== undefined && (reading.fiveHour?.usedPercent !== undefined || reading.weekly?.usedPercent !== undefined);

/** A passive record, as a usage reading. */
export function passiveUsageReading(record: PassiveUsageRecord): CredentialUsageReading {
  return {
    source: record.source,
    at: record.at,
    ...(record.fiveHour === undefined ? {} : { fiveHour: record.fiveHour }),
    ...(record.weekly === undefined ? {} : { weekly: record.weekly }),
  };
}

/** Whether the scheduled pass should make the active free read: no passive reading inside the interval. */
export function needsActiveUsageRead(
  passive: PassiveUsageRecord | undefined,
  now: number,
  intervalMs: number,
): boolean {
  return (
    !hasSignal(passive === undefined ? undefined : passiveUsageReading(passive)) ||
    now - (passive?.at ?? 0) >= intervalMs
  );
}

/**
 * WHEN {@link needsActiveUsageRead} next turns true for a credential: the instant a scheduler must give it
 * the active free read, so the read can be armed for that moment instead of asked about on a timer.
 *
 * A passive reading that measured something holds the read off until it is one interval old; with none,
 * the last time a pass observed the credential does (`observedAt`), so a login no session uses is read
 * once an interval, exactly as a fixed pass reads it. Never observed and no passive reading is due now
 * (`-Infinity`).
 */
export function activeUsageReadDueAt(
  passive: PassiveUsageRecord | undefined,
  observedAt: number | undefined,
  intervalMs: number,
): number {
  const measured = passive !== undefined && hasSignal(passiveUsageReading(passive)) ? passive.at : undefined;
  return Math.max(measured ?? Number.NEGATIVE_INFINITY, observedAt ?? Number.NEGATIVE_INFINITY) + intervalMs;
}

/** The newest reading that measured something, or two unknown windows. */
export function chooseCredentialUsage(readings: readonly (CredentialUsageReading | undefined)[]): CredentialUsage {
  const newest = readings.filter(hasSignal).sort((left, right) => right.at - left.at)[0];
  if (newest === undefined) return { fiveHour: {}, weekly: {} };
  return { fiveHour: newest.fiveHour ?? {}, weekly: newest.weekly ?? {}, source: newest.source, at: newest.at };
}

/** How long a login FILE that appears waits after the last read of the same tool's terminal sign-in, by anybody. */
export const HOST_FILE_READ_MS = 10 * 60 * 1_000;

/**
 * THE ONE RULE FOR ASKING THE MAKER: a login whose free read was asked for less than this long ago is not asked again, whoever
 * wishes it (Check now, a pass, the clock, a new sign-in): the wish is answered from what is kept. Ten wishes in one moment are one
 * request (the per-login flight), and ten in the next half minute are none. A login that was removed, or signed in again, is asked
 * at once ({@link CredentialStatusService.forgetRecord}); so is one whose last read brought NO number when a person presses Check now
 * (that press is the proof that clears it), and one whose token a Check now has just renewed. A clock set back never holds a login. Only the terminal's own sign-in has a rule of its own
 * ({@link HOST_FILE_READ_MS}), because a ferret can write its file.
 *
 * A MOVE is held by another MOVE's read alone ({@link MOVE_READ_MS}): a ferret stands at its limit, and the number the clock or a press brought some seconds ago
 * may already be wrong, or stand behind one a status line wrote since.
 */
export const ASK_AGAIN_MS = 30 * 1_000;

/** A move has the maker asked about one login at most this often; a last read that brought no number does not count. */
const MOVE_READ_MS = 60 * 1_000;

/** A move's wish for a number. `held`: nobody was asked, because another move asked less than {@link MOVE_READ_MS} ago, so it was no try. */
export type MoveRead = CredentialStatusView & { readonly held?: true };

/** A key with less than this left is taken as run out: it could end on the way to its maker. */
const CLOCK_KEY_LEEWAY_MS = 60 * 1_000;

/** What a read by the clock came to. `run-out`: its key has, so nobody was asked. `not-asked`: it was asked about a moment ago, or is not ours to read. */
export type ClockRead =
  | { readonly kind: 'asked' }
  | { readonly kind: 'too-often'; readonly retryAfterMs?: number }
  | { readonly kind: 'run-out' }
  | { readonly kind: 'not-asked' };

/** Whether the sign-in file holds an access key that still works for a while, so a read needs no renewal. */
function keyStillGood(local: LocalCredentialFacts, now: number): boolean {
  const from = now + CLOCK_KEY_LEEWAY_MS;
  if (local.codex !== undefined)
    return local.codex.state === 'tokens' && local.codex.hasAccess && (local.codex.accessExpiresAt ?? Infinity) > from;
  return local.claude?.state !== 'ended' && localReadingAt(local, from).state === 'valid';
}

/** How long each window lasts, for a reading whose company named no reset. */
const WINDOW_MS = { fiveHour: 5 * 60 * 60 * 1_000, weekly: 7 * 24 * 60 * 60 * 1_000 } as const;

/**
 * A reading without the windows that have reset since it was taken. For a login nothing reads again by itself (a sign-in
 * shared with the terminal): its last number may be days old, and "100% used" from before a reset would go on saying the
 * login is at its limit. An older window is UNKNOWN, never 0%.
 */
export function usageStillRunning(
  reading: CredentialUsageReading | undefined,
  now: number,
): CredentialUsageReading | undefined {
  if (reading === undefined) return undefined;
  const { fiveHour, weekly, ...taken } = reading;
  const runs = (window: FleetUsageWindow | undefined, lasts: number): window is FleetUsageWindow =>
    window !== undefined && (window.resetAt ?? reading.at + lasts) > now;
  return {
    ...taken,
    ...(runs(fiveHour, WINDOW_MS.fiveHour) ? { fiveHour } : {}),
    ...(runs(weekly, WINDOW_MS.weekly) ? { weekly } : {}),
  };
}

/** A free read's answer, as a usage reading — or nothing, when it measured nothing. */
export function activeUsageReading(
  source: 'anthropic-usage' | 'codex-usage',
  result: FleetUsageProbeResult,
  at: number,
): CredentialUsageReading | undefined {
  const reading: CredentialUsageReading = {
    source,
    at,
    ...(result.shortWindow === undefined ? {} : { fiveHour: result.shortWindow }),
    ...(result.longWindow === undefined ? {} : { weekly: result.longWindow }),
  };
  return hasSignal(reading) ? reading : undefined;
}

// ── The service ──────────────────────────────────────────────────────────────────────────────────

/**
 * The last free read of one login, as it is kept on disk (`state/logins/record.json`): the two windows, when it was read and by what.
 * Instants, percentages and a closed word only.
 */
export interface RecordedReading {
  readonly readAt: number;
  readonly readBy: 'anthropic-usage' | 'codex-usage';
  readonly fiveHour?: FleetUsageWindow;
  readonly weekly?: FleetUsageWindow;
}

/**
 * Where the last free read of each login is kept so a restart does not empty it. Logins writes it and nobody else reads it.
 * A record that cannot be read answers `undefined` (never read); a write that fails throws and the caller says nothing of it.
 */
export interface CredentialRecordStore {
  read(id: string): Promise<RecordedReading | undefined>;
  write(id: string, reading: RecordedReading): Promise<void>;
  /** The login's kept number goes (it was removed, or signed in again). */
  forget(id: string): Promise<void>;
}

/** A free read, as the record keeps it. */
function recordedReadingOf(reading: CredentialUsageReading, readBy: RecordedReading['readBy']): RecordedReading {
  return {
    readAt: reading.at,
    readBy,
    ...(reading.fiveHour === undefined ? {} : { fiveHour: reading.fiveHour }),
    ...(reading.weekly === undefined ? {} : { weekly: reading.weekly }),
  };
}

/** The record's reading, as a usage reading. */
function readingOfRecorded(record: RecordedReading): CredentialUsageReading {
  return {
    source: record.readBy,
    at: record.readAt,
    ...(record.fiveHour === undefined ? {} : { fiveHour: record.fiveHour }),
    ...(record.weekly === undefined ? {} : { weekly: record.weekly }),
  };
}

/** Where heads are kept. The daemon decides how durable; {@link InMemoryCredentialStatusStore} is one. */
interface CredentialStatusStore {
  read(id: string): Promise<CredentialStatusHead | undefined>;
  write(id: string, head: CredentialStatusHead): Promise<void>;
}

/** Heads for one process's lifetime. A restart starts every credential from its local read again. */
export class InMemoryCredentialStatusStore implements CredentialStatusStore {
  readonly #heads = new Map<string, CredentialStatusHead>();

  async read(id: string): Promise<CredentialStatusHead | undefined> {
    return this.#heads.get(id);
  }

  async write(id: string, head: CredentialStatusHead): Promise<void> {
    this.#heads.set(id, CredentialStatusHeadSchema.parse(head));
  }
}

/** One credential, as the service needs it: its id and where its store is. */
export interface CredentialSubject {
  readonly id: string;
  readonly resolution: CredentialStoreResolution;
}

/** How a local read treats facts kept from an earlier read of the same store. */
interface CredentialReadOptions {
  /** Read the store itself. A Codex refresh judges itself by the file before and after, so it must. */
  readonly fresh?: boolean;
}

/** The free read's answer, and the facts of the very material whose token it sent: ONE read of the store. */
export interface ActiveUsageRead {
  readonly result: FleetUsageProbeResult;
  readonly local: LocalCredentialFacts;
}

/** What the terminal's own Claude sign-in says about itself (see {@link CredentialStatusService.hostClaudeHealth}). */
export type HostClaudeHealth =
  | { readonly kind: 'alive' }
  | {
      readonly kind: 'ended';
      readonly reason: LoginEndedReason;
      /** What the file proved, as words that hold no part of a token: two looks agree only when this is the same. */
      readonly proof: string;
    }
  | { readonly kind: 'unknown' };

/** What reading a host login's file yields: facts with no token in them, or the reason there are none. */
export type HostCredentialFacts =
  | {
      readonly outcome: 'found';
      readonly facts: LocalCredentialFacts;
      /**
       * A short digest of the sign-in's own renewal token, computed by the adapter: it names WHICH sign-in the terminal holds, so a
       * number taken under another one is not taken for this one. Absent when the file names none; never a token.
       */
      readonly signIn?: string;
    }
  | { readonly outcome: 'absent' }
  | { readonly outcome: 'unreadable'; readonly reason: string };

export interface CredentialStatusPorts {
  /**
   * The store's local facts (`CachedCredentialReads.local`): a classification's inputs and a digest,
   * never material. It may answer facts kept from an earlier read of a store that has not changed.
   */
  local(resolution: StoredCredentialResolution, options?: CredentialReadOptions): Promise<LocalCredentialFacts>;
  /** The newest passive reading for a credential: its statusLine file, or its attributed rollouts. */
  passiveUsage(subject: CredentialSubject): Promise<PassiveUsageRecord | undefined>;
  /**
   * Stores `record` as the passive reading of the credential in place of the one there, whatever its figures (a real read that found
   * a LOWER number for the same window: a limit reset by hand). Absent: nothing is stored (a store with no passive file).
   */
  rebasePassiveUsage?(subject: CredentialSubject, record: PassiveUsageRecord): Promise<void>;
  /**
   * The free read — one bodyless GET, and the Codex one is never login evidence — made with a token from
   * ONE read of the store, whose facts come back with the answer so nothing reads the store again.
   */
  activeUsage(resolution: StoredCredentialResolution): Promise<ActiveUsageRead>;
  /** The explicit Codex refresh (Check now only). */
  readonly refresh: FleetTokenRefreshPort;
  readonly heads: CredentialStatusStore;
  /**
   * The last free read of each login Ferretry holds, kept over a restart. Absent: nothing is kept (every restart starts empty,
   * as before). The terminal's own sign-in is never in it.
   */
  readonly record?: CredentialRecordStore;
  /**
   * The person's own Claude credential file (`store: host`), read once and already reduced to its expiry and shape by
   * the adapter: no token reaches this service. Absent when nothing is wired; `absent` / `unreadable` (macOS keeps it in
   * the keychain) condemns nothing.
   */
  hostFacts?(harness: 'claude'): Promise<HostCredentialFacts>;
  /**
   * What is left on the person's OWN sign-in (`store: host`): one free read with that sign-in's token, already reduced to
   * numbers by the adapter. Nothing when there are none. Called by {@link CredentialStatusService.readHostUsage} only.
   */
  hostUsage?(harness: HarnessKind): Promise<CredentialUsageReading | undefined>;
  /**
   * The passive number (the status line's `usage.json`) of a login kept in the terminal, ONLY while the terminal still holds the sign-in
   * it was taken under: `signIn` is the digest of the sign-in now ({@link HostCredentialFacts}). The adapter keeps the digest the
   * number was taken under; a different or unknown one (or none kept yet) removes the old number and keeps the new digest, so
   * another account's 96% is never shown for this one and never held over a lower new number (the rule is `host-sign-in.ts`). `proof`:
   * the windows of a real read of the account the terminal holds now.
   */
  hostPassiveUsage?(
    subject: CredentialSubject,
    signIn: string,
    proof?: readonly SeenWindow[],
  ): Promise<PassiveUsageRecord | undefined>;
  /**
   * The NAMES the vault holds (never a value; `undefined` when it cannot be listed). An environment login is Ready only
   * when every `${secret:NAME}` it names is among them. Absent: that is not judged.
   */
  secretNames?(): Promise<ReadonlySet<string> | undefined>;
  now(): number;
  /** The usage pass's interval: a passive reading younger than this makes the active read unnecessary. */
  readonly usageIntervalMs: number;
}

/** What a surface shows for one credential. */
export interface CredentialStatusView {
  readonly id: string;
  readonly harness: HarnessKind;
  readonly status: CredentialStatus;
  readonly usage: CredentialUsage;
}

/** How a read treats a check of the credential that is running right now. */
export interface CredentialViewOptions {
  /**
   * Answer from what is already known, as if no check were running. For a reader that CACHES the
   * answer: "Checking" is true only while the flight lasts, and a cached row outlives it, so the row
   * would go on saying "not known" for its whole lifetime about a check that has long concluded.
   */
  readonly settled?: boolean;
}

/**
 * One credential's status and usage, observed on the existing schedule or checked by a person.
 *
 * Every Codex refresh and every check runs under ONE per-credential {@link SingleFlight}: a Check now
 * that arrives while another is running joins it rather than spending a second single-use token, and
 * the same gate is what a launch renewal (U12) takes. Status reads see it as "Checking".
 *
 * Nothing here throws on a port failure: a read that fails is an unreadable credential, and a probe
 * that throws is an inconclusive check.
 */
export class CredentialStatusService {
  readonly #flight = new SingleFlight<CredentialStatusView>();
  /** The automatic renewals running now: a person's Check now shares one and then makes its own usage read. */
  readonly #renewing = new Map<string, Promise<CredentialStatusView>>();

  constructor(private readonly ports: CredentialStatusPorts) {}

  /**
   * Whether a check or refresh of this credential is in flight now. A read by the clock is not one: nobody asked for it, and a login that
   * works must not read "Checking" (which a move takes for "not usable") because its number is being renewed.
   */
  busy(id: string): boolean {
    return this.#flight.busy(id) && !this.#clockReads.has(id);
  }

  /** The reads the clock has under way, by login: each ends, whatever it came to. */
  readonly #clockReads = new Map<string, Promise<void>>();

  /**
   * Whoever else wants something of a login waits for the clock's read of it first and then does its OWN work: joined, a press or a start
   * would take the clock's answer for its own, and a Codex key that was due would not be renewed. Nothing to wait for answers `undefined`,
   * so no caller loses a turn to it.
   */
  #afterClock(id: string): Promise<void> | undefined {
    return this.#clockReads.get(id);
  }

  /**
   * The login health job's read: ONE fresh read of the store, and the view decided from exactly those facts. No network, no
   * refresh, and not under the per-credential flight (a read changes nothing a refresh could race).
   */
  async healthRead(
    subject: CredentialSubject,
  ): Promise<{ readonly view: CredentialStatusView; readonly local?: LocalCredentialFacts }> {
    const resolution = stored(subject.resolution);
    if (resolution === undefined) return { view: await this.#view(subject, false) };
    const local = await this.#local(resolution, true);
    return { view: await this.#view(subject, false, local), local };
  }

  /**
   * What the terminal's own Claude sign-in says about itself, for the login health job's MARK only: one read of its own
   * file, nothing written, renewed, refreshed or leased. `ended` only when the file is PROVABLY dead (the same rule that
   * puts "Needs sign-in" on its row, {@link decideHostClaudeStatus}); `alive` when it was read and is not; `unknown` when
   * it is absent, unreadable, half written, holds no OAuth sign-in, cannot be read at all or no reader is wired: that condemns and restores nothing.
   */
  async hostClaudeHealth(): Promise<HostClaudeHealth> {
    if (this.ports.hostFacts === undefined) return { kind: 'unknown' };
    let read: HostCredentialFacts;
    try {
      read = await this.ports.hostFacts('claude');
    } catch {
      return { kind: 'unknown' };
    }
    if (read.outcome !== 'found') return { kind: 'unknown' };
    const decided = decideHostClaudeStatus(read.facts, this.ports.now());
    if (decided.word !== 'needs_sign_in') {
      // Alive means a file that READS as a signed-in login (an access token in it, not provably dead). A file that cannot be parsed, is half
      // written or holds no OAuth sign-in at all says nothing: it neither condemns nor clears.
      const shape = read.facts.shape;
      return shape.kind === 'tokens' && shape.hasAccess ? { kind: 'alive' } : { kind: 'unknown' };
    }
    // A file that says it ended names why; one whose access token ran out with nothing to renew it is a refresh that cannot happen.
    return {
      kind: 'ended',
      reason: decided.ended ?? 'refresh_expired',
      proof: JSON.stringify([decided.reason, decided.ended ?? null, decided.since ?? null]),
    };
  }

  /** The status and usage from what is already known. No network, no refresh. */
  async view(subject: CredentialSubject, options: CredentialViewOptions = {}): Promise<CredentialStatusView> {
    return await this.#view(subject, options.settled !== true && this.busy(subject.id));
  }

  /**
   * What the EXISTING usage pass calls for each credential: the passive reading, then — only when it
   * is older than the pass interval — the one free read. Never a refresh.
   *
   * The store is read at most ONCE: the free read's own material gives the facts the view is decided
   * from, and a pass with no free read decides from the facts kept for an unchanged store.
   */
  async observe(subject: CredentialSubject): Promise<CredentialStatusView> {
    const clock = this.#afterClock(subject.id);
    if (clock !== undefined) await clock;
    return await this.#flight.run(subject.id, async () => {
      const resolution = stored(subject.resolution);
      let local: LocalCredentialFacts | undefined;
      if (resolution !== undefined) {
        const passive = await this.#passive(subject);
        if (needsActiveUsageRead(passive, this.ports.now(), this.ports.usageIntervalMs)) {
          local = (await this.#activeRead(subject, resolution))?.local;
        }
      }
      return await this.#view(subject, false, local);
    });
  }

  /**
   * A person's **Check now** (§8.1.2, §8.2.2). Claude: the same free read, forced. Codex: one refresh
   * under the lock — the file is re-read first, so a refresh some other process just finished is
   * observed rather than repeated — then the free read for usage.
   */
  async checkNow(subject: CredentialSubject): Promise<CredentialStatusView> {
    const clock = this.#afterClock(subject.id);
    if (clock !== undefined) await clock;
    // An automatic renewal is already refreshing this login: that refresh is SHARED (never a second one), and this explicit
    // Check now then runs its own authorized usage read once, after it.
    const renewing = this.#renewing.get(subject.id);
    if (renewing !== undefined) {
      await renewing.catch(() => undefined);
      return await this.#flight.run(subject.id, async () => {
        return await this.#view(subject, false, await this.#readStored(subject));
      });
    }
    return await this.#flight.run(subject.id, async () => {
      const resolution = stored(subject.resolution);
      // A token this press just renewed is read at once, and so is a login whose last read brought nothing: the press was for that.
      const renewed =
        resolution !== undefined && isHarness(resolution, 'codex')
          ? (await this.#codexRefresh(subject.id, resolution)).observation.kind === 'advanced'
          : false;
      return await this.#view(subject, false, await this.#readStored(subject, renewed));
    });
  }

  /** When each tool's terminal sign-in was last asked about, by anybody: what {@link readHostUsage} limits a file by. */
  readonly #hostAskedAt = new Map<HarnessKind, number>();
  /**
   * What the last read of each tool's terminal sign-in said. By TOOL and not by login: every login shared with the terminal
   * is that one sign-in, and a number kept under a login's name would be shown for another account when the login changes
   * its kind or its name is used again.
   */
  readonly #hostRead = new Map<HarnessKind, CredentialUsageReading>();
  /** The sign-in the terminal held when each tool's last read was made; a read of another sign-in does not count. */
  readonly #hostReadSignIn = new Map<HarnessKind, string | undefined>();

  /**
   * The free usage read of a sign-in shared with the terminal, and the view after it. Its own door, because the owner
   * allowed that token for this read only: {@link observe} and {@link checkNow} (which a start also runs) never make it. The
   * answer is numbers and is not login evidence, so it never touches the status. A read that brings none drops
   * the last: the terminal may be signed in to another account by now, whose limit the old number is not.
   *
   * A `person` (Check now, a finished sign-in) always reads. A login `file` that appears reads at most once in
   * {@link HOST_FILE_READ_MS} for each tool, whatever the login is called: a ferret can write a login file, take it away and
   * write it again, and must not make the owner's token go out as often as it likes.
   */
  async readHostUsage(subject: CredentialSubject, by: 'person' | 'file'): Promise<CredentialStatusView> {
    const { harness } = subject.resolution;
    const askedAt = this.#hostAskedAt.get(harness);
    if (by === 'file' && askedAt !== undefined && this.ports.now() - askedAt < HOST_FILE_READ_MS)
      return await this.#view(subject, false);
    // Marked before anything waits, so two files that appear together are one read.
    if (subject.resolution.store === 'host') this.#hostAskedAt.set(harness, this.ports.now());
    return await this.#flight.run(subject.id, async () => {
      if (subject.resolution.store === 'host' && this.ports.hostUsage !== undefined) {
        const signInBefore = this.#tracksSignIn(subject.resolution) ? await this.#hostSignIn() : undefined;
        const reading = await this.ports.hostUsage(harness).catch(() => undefined);
        if (reading === undefined) {
          this.#hostRead.delete(harness);
          this.#hostReadSignIn.delete(harness);
        } else {
          // The sign-in is read before the number was asked for and again after it came: a sign-in in between puts the number under
          // none, never under the new one.
          const after = this.#tracksSignIn(subject.resolution) ? await this.#hostSignIn() : undefined;
          const signIn = after !== undefined && after === signInBefore ? after : undefined;
          this.#hostRead.set(harness, reading);
          this.#hostReadSignIn.set(harness, signIn);
          await this.#proveHostRead(subject, signIn, reading);
        }
      }
      return await this.#view(subject, false);
    });
  }

  /** How many times each login's number was forgotten: a free read that began before one does not keep what it found. */
  readonly #forgotten = new Map<string, number>();

  /** When the maker was last asked about each login: what {@link ASK_AGAIN_MS} limits a login by. */
  readonly #askedAt = new Map<string, number>();

  /** When a move last had the maker asked about each login: the one read that holds the next move. */
  readonly #moveAskedAt = new Map<string, number>();

  /** How many times the maker has answered, or failed to, about each login: what tells a true read from work that asked nobody. */
  readonly #makerAnswers = new Map<string, number>();

  /** Whether the last read of each login brought a number: a read that brought none does not hold back a person's Check now. */
  readonly #broughtNumber = new Map<string, boolean>();

  /**
   * The free read of a login's own sign-in: forced when `again`, or when the last read of it brought no number. Nothing for a login that
   * has no store of its own (an environment variable, or one that could not be found).
   */
  async #readStored(subject: CredentialSubject, again = false): Promise<LocalCredentialFacts | undefined> {
    const resolution = stored(subject.resolution);
    if (resolution === undefined) return undefined;
    return (await this.#activeRead(subject, resolution, again || this.#lastBroughtNothing(subject.id)))?.local;
  }

  /** Whether a Check now is let through the hold: the last read of this login brought no number. */
  #lastBroughtNothing(id: string): boolean {
    return this.#broughtNumber.get(id) === false;
  }

  /**
   * The free usage read of one login, asked for by a move that is about to be made (the number of a target). On demand only,
   * held by another move's read alone ({@link MOVE_READ_MS}). It never refreshes a token (a Codex login is read, not renewed) and keeps nothing but
   * the number. The terminal's own sign-in is NEVER read here: the owner allowed that read for a login added, signed in or checked
   * by a person, and for nothing else.
   */
  async readForMove(subject: CredentialSubject): Promise<MoveRead> {
    if (subject.resolution.store === 'host') return await this.#view(subject, false);
    // Whatever runs for this login is waited for, and it is this wish's answer only when the MAKER answered in it: a renewal, or a read that
    // was held back, asked nobody, and a move that took it for a try would leave a ferret at its limit.
    const answers = this.#makerAnswers.get(subject.id) ?? 0;
    for (let running = this.#flight.running(subject.id); running !== undefined; ) {
      await running.catch(() => undefined);
      if ((this.#makerAnswers.get(subject.id) ?? 0) !== answers) return await this.#view(subject, false);
      running = this.#flight.running(subject.id);
    }
    const now = this.ports.now();
    const asked = this.#moveAskedAt.get(subject.id);
    const tooSoon =
      asked !== undefined && asked <= now && now - asked < MOVE_READ_MS && !this.#lastBroughtNothing(subject.id);
    if (tooSoon) return { ...(await this.#view(subject, false)), held: true };
    // Marked and begun with no wait between, so a second move finds this read running.
    this.#moveAskedAt.set(subject.id, now);
    return await this.#flight.run(
      subject.id,
      async () => await this.#view(subject, false, await this.#readStored(subject, true)),
    );
  }

  /**
   * The free usage read the CLOCK asks for (`health/quota-clock.ts`): the one door by time, under the same flight and the same half
   * minute as everybody's. It NEVER renews: the sign-in file is read first, and a login whose access key has run out (or runs out
   * within {@link CLOCK_KEY_LEEWAY_MS}) is not asked about at all, because only a renewal could make that read work and a refused
   * renewal empties the login. Only a login Ferretry holds: the terminal's own sign-in is never read by time.
   */
  async readByClock(subject: CredentialSubject): Promise<ClockRead> {
    const resolution = stored(subject.resolution);
    if (resolution === undefined || subject.resolution.store !== 'ferretry') return { kind: 'not-asked' };
    // Somebody is at this login already: the clock has nothing to add, and comes back in a minute.
    if (this.#flight.busy(subject.id)) return { kind: 'not-asked' };
    let answer: ClockRead = { kind: 'not-asked' };
    const reading = this.#flight.run(subject.id, async () => {
      const local = await this.#local(resolution, true);
      if (!keyStillGood(local, this.ports.now())) {
        answer = { kind: 'run-out' };
        return await this.#view(subject, false, local);
      }
      const asked = await this.#activeRead(subject, resolution);
      if (asked !== undefined)
        answer =
          asked.result.limited === undefined ? { kind: 'asked' } : { kind: 'too-often', ...asked.result.limited };
      return await this.#view(subject, false, asked?.local ?? local);
    });
    this.#clockReads.set(
      subject.id,
      reading.then(
        () => undefined,
        () => undefined,
      ),
    );
    try {
      await reading;
    } finally {
      this.#clockReads.delete(subject.id);
    }
    return answer;
  }

  /**
   * The refresher's renewal of a Codex login: the SAME refresh as {@link checkNow} (the harness's own command, under the
   * same per-credential flight) and NOTHING else: no usage read, so no token is sent anywhere by Ferretry. Returns what the
   * refresh came to, as one closed word: it never says why, and never carries output. A call that joins a refresh already
   * running (a person's Check now) did not run one itself and reports `unchanged`.
   */
  async renewCodex(subject: CredentialSubject, signal?: AbortSignal, canStart?: () => boolean): Promise<RenewOutcome> {
    signal?.throwIfAborted();
    if (subject.resolution.store !== 'ferretry' || 'unavailable' in subject.resolution) return 'not_owned';
    const resolution = stored(subject.resolution);
    if (resolution === undefined || !isHarness(resolution, 'codex')) return 'unavailable';
    const clock = this.#afterClock(subject.id);
    if (clock !== undefined) await refreshStep(signal, () => clock);
    let outcome: RenewOutcome = 'unchanged';
    const joined = this.#flight.busy(subject.id);
    // A deadline-scoped renewal must never adopt work whose child it cannot cancel. No new refresh is started.
    if (joined && signal !== undefined) return 'unavailable';
    const running = this.#flight.run(subject.id, async () => {
      const refreshed = await this.#codexRefresh(subject.id, resolution, signal, canStart);
      outcome = renewOutcomeOf(refreshed.observation);
      // The view is decided from the facts the refresh JUST read: no further read of the sign-in file.
      return await refreshStep(signal, () => this.#view(subject, false, refreshed.local));
    });
    if (joined) {
      await refreshStep(signal, () => running);
      return outcome;
    }
    this.#renewing.set(subject.id, running);
    try {
      await running;
    } finally {
      if (this.#renewing.get(subject.id) === running) this.#renewing.delete(subject.id);
    }
    return outcome;
  }

  /** The free read, folded into the head: what it came to. `undefined` when nobody was asked (the half minute is not over). */
  async #activeRead(
    subject: CredentialSubject,
    resolution: StoredCredentialResolution,
    through = false,
  ): Promise<{ readonly local?: LocalCredentialFacts; readonly result: FleetUsageProbeResult } | undefined> {
    const id = subject.id;
    // The one rule: a login asked about a moment ago is not asked again (a mark in the future, from a clock set back, holds nothing).
    // `through` is a Check now that the hold must not stop. Marked before anything waits.
    const asked = this.#askedAt.get(id);
    const now = this.ports.now();
    if (!through && asked !== undefined && asked <= now && now - asked < ASK_AGAIN_MS) return undefined;
    this.#askedAt.set(id, now);
    const forgotten = this.#forgotten.get(id) ?? 0;
    let read: ActiveUsageRead | undefined;
    try {
      read = await this.ports.activeUsage(resolution);
    } catch {
      read = undefined;
    }
    this.#makerAnswers.set(id, (this.#makerAnswers.get(id) ?? 0) + 1);
    const result = read?.result ?? { usageBased: true, ok: false, credentialSignal: 'inconclusive' };
    const at = this.ports.now();
    const head = (await this.ports.heads.read(id)) ?? {};
    const source = byHarness(resolution.harness, {
      claude: () => 'anthropic-usage' as const,
      codex: () => 'codex-usage' as const,
    });
    // A read that began before the login was removed or signed in again may be of the account before: its number is not kept.
    const usage = (this.#forgotten.get(id) ?? 0) === forgotten ? activeUsageReading(source, result, at) : undefined;
    this.#broughtNumber.set(id, usage !== undefined);
    let next: CredentialStatusHead = usage === undefined ? head : { ...head, activeUsage: usage };
    // Codex's usage read is NOT login evidence (it answers for a stale token): it never touches the
    // conclusion. Claude's is the proof, pinned to the digest of the very material whose token it sent —
    // so a login replaced while the read was out is never the one its answer lands on.
    if (isKind(resolution.harness, 'claude')) {
      next = foldClaudeSignal(next, result.credentialSignal, at, read?.local.fingerprint);
    }
    await this.ports.heads.write(id, next);
    // The number is kept on disk too, so a restart of the daemon does not empty it. A record that cannot be written changes nothing here.
    if (usage !== undefined)
      await this.ports.record?.write(id, recordedReadingOf(usage, source)).catch(() => undefined);
    // A real read that finds the same window LOWER than the stored passive number takes its place (a limit reset by hand).
    if (usage !== undefined && this.ports.rebasePassiveUsage !== undefined) {
      const rebased = rebasedPassiveUsage(await this.#passive(subject), usage);
      if (rebased !== undefined) await this.ports.rebasePassiveUsage(subject, rebased).catch(() => undefined);
    }
    return { ...(read === undefined ? {} : { local: read.local }), result };
  }

  async #codexRefresh(
    id: string,
    resolution: StoredCredentialResolution,
    signal?: AbortSignal,
    canStart?: () => boolean,
  ): Promise<{ readonly observation: CodexRefreshObservation; readonly local: LocalCredentialFacts }> {
    // Every read here is FRESH: the refresh is judged by the file before and after, and a kept answer
    // could hide the very write that proves it worked.
    const before = await refreshStep(signal, () => this.#codexLocal(resolution, true));
    await refreshStep(signal, async () => await this.ports.refresh.prepare?.());
    // No await from this guard through the adapter's spawn. A launch even REQUESTED while we held the lease refuses it.
    if (canStart?.() === false) throw new Error('a launch crossed the renewal request');
    // The canonical file's directory IS a Codex home: the refresh rewrites the one file every runtime
    // links to, which is what makes an explicit refresh safe now (§9.1).
    const home = isHarness(resolution, 'codex') ? dirname(resolution.canonicalFile) : '';
    let attempt: Awaited<ReturnType<FleetTokenRefreshPort['refresh']>>;
    try {
      signal?.throwIfAborted();
      attempt = await this.ports.refresh.refresh(
        { accountId: id, kind: 'codex', home },
        async () => codexFileAdvanced(before, await this.#codexLocal(resolution, true)),
        signal,
      );
    } catch {
      attempt = { outcome: 'error', reason: 'the refresh could not be run' };
    }
    const afterLocal = await refreshStep(signal, () => this.#local(resolution, true));
    const after = codexLocalOf(afterLocal);
    const observation: CodexRefreshObservation = codexFileAdvanced(before, after)
      ? { kind: 'advanced' }
      : attempt.outcome === 'ran'
        ? {
            kind: 'failed',
            failure: classifyCodexRefreshFailure(attempt.evidence ?? { codes: [], unauthorized: false }),
          }
        : { kind: 'not_run' };
    const head = (await refreshStep(signal, () => this.ports.heads.read(id))) ?? {};
    await refreshStep(signal, () =>
      this.ports.heads.write(id, foldCodexRefresh(head, observation, this.ports.now(), after)),
    );
    return { observation, local: afterLocal };
  }

  /** The status and usage, decided from `known` facts when a read just produced them, else the port's. */
  async #view(
    subject: CredentialSubject,
    checking: boolean,
    known?: LocalCredentialFacts,
  ): Promise<CredentialStatusView> {
    const harness = subject.resolution.harness;
    const resolution = stored(subject.resolution);
    if (resolution === undefined) {
      return {
        id: subject.id,
        harness,
        status:
          (await this.#hostStatus(subject.resolution)) ?? decideStorelessStatus(subject.resolution, await this.#held()),
        usage: await this.#hostUsageOf(subject),
      };
    }
    const head = (await this.ports.heads.read(subject.id)) ?? {};
    const passive = await this.#passive(subject);
    const local = known ?? (await this.#local(resolution, false));
    const now = this.ports.now();
    const decided = byHarness(resolution.harness, {
      claude: () =>
        withPlan(
          decideClaudeStatus({
            local: localReadingAt(local, now),
            head,
            ...(passive === undefined ? {} : { passive }),
            checking,
            now,
            ...(local.claude?.state === 'ended' ? { endedReason: local.claude.reason } : {}),
          }),
          local.claude?.planType,
        ),
      codex: () => decideCodexStatus({ ...codexLocalOf(local), head, checking, now }),
    });
    return {
      id: subject.id,
      harness,
      status: decided,
      usage: chooseCredentialUsage([
        passive === undefined ? undefined : passiveUsageReading(passive),
        head.activeUsage,
        await this.#recorded(subject.id),
      ]),
    };
  }

  /** The last numbers of a sign-in shared with the terminal, while their windows still run. */
  #hostUsage(subject: CredentialSubject, current?: string): CredentialUsageReading | undefined {
    if (subject.resolution.store !== 'host') return undefined;
    const { harness } = subject.resolution;
    // Where the sign-in is told apart, a read counts only for the sign-in it was made under.
    if (
      this.#tracksSignIn(subject.resolution) &&
      (current === undefined || this.#hostReadSignIn.get(harness) !== current)
    )
      return undefined;
    return usageStillRunning(this.#hostRead.get(harness), this.ports.now());
  }

  /** The usage of a login with no store of ours: the last Check now and the status line's number, the newer one, while their windows run. */
  async #hostUsageOf(subject: CredentialSubject): Promise<CredentialUsage> {
    const signIn = this.#tracksSignIn(subject.resolution) ? await this.#hostSignIn() : undefined;
    return chooseCredentialUsage([
      this.#hostUsage(subject, signIn),
      usageStillRunning(await this.#hostPassive(subject, signIn), this.ports.now()),
    ]);
  }

  /** Whether the numbers of a login kept in the terminal are tied to the sign-in they were taken under (Claude, with both ports wired). */
  #tracksSignIn(resolution: CredentialStoreResolution): boolean {
    return (
      resolution.store === 'host' &&
      isKind(resolution.harness, 'claude') &&
      this.ports.hostFacts !== undefined &&
      this.ports.hostPassiveUsage !== undefined
    );
  }

  /** The digest of the sign-in the terminal holds now; `undefined` when it cannot be told (then no number counts, nothing is changed). */
  async #hostSignIn(): Promise<string | undefined> {
    try {
      const read = await this.ports.hostFacts?.('claude');
      return read?.outcome === 'found' ? read.signIn : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * The status line's own number for a Claude sign-in kept in the terminal, while the terminal holds the sign-in it was taken under
   * (see {@link CredentialStatusPorts.hostPassiveUsage}). Nothing reads the token and nothing goes out: the file's digest and the
   * folder's own numbers only. Unknown whether it is the same sign-in: no number.
   */
  async #hostPassive(
    subject: CredentialSubject,
    signIn: string | undefined,
  ): Promise<CredentialUsageReading | undefined> {
    if (signIn === undefined || !this.#tracksSignIn(subject.resolution)) return undefined;
    try {
      const record = await this.ports.hostPassiveUsage?.(subject, signIn);
      return record === undefined ? undefined : passiveUsageReading(record);
    } catch {
      return undefined;
    }
  }

  /**
   * A real read (Check now) of the terminal's sign-in is proof of the account it is for: it is kept with that sign-in's digest, it
   * tells the folder which windows are the account's own, and a LOWER figure of the same window takes the status line number's place.
   */
  async #proveHostRead(
    subject: CredentialSubject,
    signIn: string | undefined,
    real: CredentialUsageReading,
  ): Promise<void> {
    if (signIn === undefined || this.ports.hostPassiveUsage === undefined) return;
    try {
      const proof = seenWindowsOf(real, this.ports.now());
      const kept = await this.ports.hostPassiveUsage(subject, signIn, proof);
      const rebased = kept === undefined ? undefined : rebasedPassiveUsage(kept, real);
      if (rebased !== undefined) await this.ports.rebasePassiveUsage?.(subject, rebased);
    } catch {
      // a number that cannot be lowered stays as it was
    }
  }

  /** A Claude login kept in the terminal, from its own file; `undefined` when it cannot be read (then it is not condemned). */
  async #hostStatus(resolution: CredentialStoreResolution): Promise<CredentialStatus | undefined> {
    if (resolution.store !== 'host' || !isKind(resolution.harness, 'claude') || this.ports.hostFacts === undefined)
      return undefined;
    let read: HostCredentialFacts;
    try {
      read = await this.ports.hostFacts('claude');
    } catch {
      return undefined;
    }
    return read.outcome === 'found' ? decideHostClaudeStatus(read.facts, this.ports.now()) : undefined;
  }

  /** The vault's secret names, or `undefined` when they cannot be listed (nothing is condemned for that). */
  async #held(): Promise<ReadonlySet<string> | undefined> {
    try {
      return await this.ports.secretNames?.();
    } catch {
      return undefined;
    }
  }

  /**
   * The number of a login that was removed, or that was signed in again (perhaps as another account, by a key that may not read usage),
   * is not that login's any more: the kept record and the free read held in memory both go, so a page never shows one account's
   * percent for another. Never rejects.
   */
  async forgetRecord(id: string): Promise<void> {
    this.#forgotten.set(id, (this.#forgotten.get(id) ?? 0) + 1);
    this.#askedAt.delete(id);
    this.#moveAskedAt.delete(id);
    this.#broughtNumber.delete(id);
    await this.ports.record?.forget(id).catch(() => undefined);
    try {
      const { activeUsage, ...rest } = (await this.ports.heads.read(id)) ?? {};
      if (activeUsage !== undefined) await this.ports.heads.write(id, rest);
    } catch {
      // a head that cannot be rewritten stays; the next free read replaces its number
    }
  }

  /** The last free read kept on disk, or `undefined` when none is kept or it cannot be read (never read). */
  async #recorded(id: string): Promise<CredentialUsageReading | undefined> {
    try {
      const kept = await this.ports.record?.read(id);
      return kept === undefined ? undefined : readingOfRecorded(kept);
    } catch {
      return undefined;
    }
  }

  async #passive(subject: CredentialSubject): Promise<PassiveUsageRecord | undefined> {
    try {
      return await this.ports.passiveUsage(subject);
    } catch {
      return undefined;
    }
  }

  async #local(resolution: StoredCredentialResolution, fresh: boolean): Promise<LocalCredentialFacts> {
    try {
      return await this.ports.local(resolution, fresh ? { fresh } : {});
    } catch {
      return UNREADABLE_CREDENTIAL_FACTS;
    }
  }

  async #codexLocal(
    resolution: StoredCredentialResolution,
    fresh: boolean,
  ): Promise<{ readonly facts: CodexAuthFacts; readonly fingerprint?: string }> {
    return codexLocalOf(await this.#local(resolution, fresh));
  }
}

/** A Codex store's facts as its status needs them: the `auth.json` facts and the file's digest. */
function codexLocalOf(local: LocalCredentialFacts): { readonly facts: CodexAuthFacts; readonly fingerprint?: string } {
  return {
    facts: local.codex ?? { state: 'unreadable' },
    ...(local.fingerprint === undefined ? {} : { fingerprint: local.fingerprint }),
  };
}

/** The resolution, when it names a store a login can be read from. */
function stored(resolution: CredentialStoreResolution): StoredCredentialResolution | undefined {
  if (resolution.store === 'environment' || 'unavailable' in resolution) return undefined;
  return resolution;
}
