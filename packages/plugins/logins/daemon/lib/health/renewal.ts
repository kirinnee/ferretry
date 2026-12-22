/**
 * The refresher's rule, pure: when an agent login's access token is due for a quiet renewal, how long a failed renewal
 * waits, and what a row says about it. No clock, no port, no token: the only inputs are two instants.
 *
 * ## The rule (docs/design/harness-login.md "The refresher")
 * A login is renewed at 80 % of its token's life, or {@link RENEW_LEAD_MS} before it expires, whichever comes FIRST. When
 * the instant it was issued is not known (Claude's file carries an expiry and no issue time), only the second half can apply.
 */
import type { LoginRenewal, LoginRenewalResult } from '../../../contract/index.ts';
import { instantFromEpochMs } from '@ferretry/std';

/** A quiet renewal starts at this share of the token's life. */
const RENEW_AT_FRACTION = 0.8;
/** ...or this long before it expires, whichever is first. */
export const RENEW_LEAD_MS = 10 * 60 * 1_000;
/** A failed (or fruitless) renewal waits this long, doubled for each one in a row, so a refusal is never a retry storm. */
export const RENEW_BACKOFF_BASE_MS = 5 * 60 * 1_000;
/** ...and never longer than this. */
export const RENEW_BACKOFF_CAP_MS = 60 * 60 * 1_000;
/** The renew-now door skips the due time and the back-off at most once per login in this window. */
export const RENEW_NOW_FLOOR_MS = 10 * 60 * 1_000;
/** Codex's own rule for an access token whose `exp` cannot be read: stale once `last_refresh` is this old. */
export const CODEX_LIFE_FALLBACK_MS = 8 * 24 * 60 * 60 * 1_000;

/** What one read of a login's own record says about its access token (instants in epoch milliseconds). */
export interface TokenLife {
  readonly issuedAt?: number;
  readonly expiresAt?: number;
}

/** When a quiet renewal is due; `undefined` when the login's expiry cannot be told (nothing is renewed ahead then). */
export function renewalDueAt(life: TokenLife): number | undefined {
  const { issuedAt, expiresAt } = life;
  if (expiresAt === undefined) return undefined;
  const lead = expiresAt - RENEW_LEAD_MS;
  if (issuedAt === undefined || issuedAt >= expiresAt) return lead;
  return Math.min(issuedAt + Math.floor((expiresAt - issuedAt) * RENEW_AT_FRACTION), lead);
}

/** How long to wait after the `failures`-th renewal in a row that failed or changed nothing (1 = the first). */
export function renewalBackoffMs(failures: number): number {
  return Math.min(RENEW_BACKOFF_BASE_MS * 2 ** Math.max(0, failures - 1), RENEW_BACKOFF_CAP_MS);
}

/**
 * - `renewed`: the harness's own refresh ran and the login's record moved;
 * - `no_change`: it ran and the record did not move (the harness renews only when it judges itself due);
 * - `failed`: it could not be run, or was refused;
 * - `needs_you`: this harness has no refresh that runs without a person; nothing was tried.
 */
type RenewalResult = LoginRenewalResult;

/** What the refresher remembers about one login (in memory: the file it reads is the truth, so a restart loses only the last result). */
export interface RenewalRecord {
  readonly nextAt?: number | undefined;
  readonly last?: { readonly at: number; readonly result: RenewalResult } | undefined;
  /** Renewals in a row that failed or changed nothing. */
  readonly failures: number;
  /** No attempt before this instant. */
  readonly notBefore?: number | undefined;
  /** The expiry a `needs_you` was said for: said once for it, and again only for a new one. */
  readonly forExpiry?: number | undefined;
}

/** What a row carries; `undefined` when there is nothing to say yet. */
export function renewalView(record: RenewalRecord | undefined): LoginRenewal | undefined {
  if (record === undefined || (record.nextAt === undefined && record.last === undefined)) return undefined;
  return {
    ...(record.nextAt === undefined ? {} : { nextAt: instantFromEpochMs(record.nextAt) }),
    ...(record.last === undefined
      ? {}
      : { last: { at: instantFromEpochMs(record.last.at), result: record.last.result } }),
  };
}
