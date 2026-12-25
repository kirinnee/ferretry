/**
 * Warden account failover — the pure selection and hysteresis engine.
 *
 * Wardens run as ephemeral sessions on accounts, and accounts fail: rate limits,
 * expired credentials, a provider refusing traffic. This module owns choosing
 * WHICH configured account the next warden spawn uses, and the per-account
 * strike and demotion bookkeeping that decides what "healthy" means.
 *
 * The hysteresis doctrine is: corroborate at the SOURCE of a signal, damp at the
 * CONSUMER. The usage feed already re-probes before reporting a limit or an auth
 * failure, so feed-corroborated evidence demotes in one strike; a raw local
 * launch failure needs `failureThreshold` consecutive strikes. Demotion is
 * always a cooldown, never a latch — recovery is automatic and positive feed
 * evidence clears a demotion early.
 *
 * Pure: no IO, no clock reads, no globals.
 */

import { accountHealthProblem, confirmedUsableAccount, usableAccount } from './account-health.ts';
import type { WardenFailoverPolicy, WardenSelectionReason } from './provenance.ts';
import { instantMs, isoFromMs } from './time.ts';

/** One configured account the warden may run on. */
export interface WardenAccount {
  readonly agent: string;
  readonly model?: string;
}

export interface WardenFailoverConfig {
  readonly policy: WardenFailoverPolicy;
  /** Consecutive uncorroborated failures before an account is demoted. */
  readonly failureThreshold: number;
  /** How long a demotion lasts. */
  readonly cooldownMinutes: number;
}

export const DEFAULT_WARDEN_FAILOVER: WardenFailoverConfig = {
  policy: 'fallback',
  failureThreshold: 3,
  cooldownMinutes: 30,
};

/** The account-health facts the selector reads from the usage feed. */
export interface WardenAccountHealth {
  readonly agent: string;
  readonly authOk?: boolean;
  readonly atLimit?: boolean;
  readonly unavailable?: boolean;
  readonly unavailableReason?: string;
  /** Epoch milliseconds the provider said to retry after. */
  readonly retryAt?: number;
}

interface WardenStrike {
  readonly count: number;
  readonly lastAt: string;
  readonly lastReason: string;
}

interface WardenLastSelection {
  readonly agent: string;
  readonly policy: WardenFailoverPolicy;
  readonly at: string;
  readonly reason: WardenSelectionReason;
}

/** Durable per-account failover bookkeeping. Persisted so a daemon restart can
 *  neither amnesty a demotion nor reset a strike count. */
export interface WardenFailoverState {
  /** Round-robin cursor: index INTO THE CONFIGURED LIST of the last selection.
   *  Scanning starts after it, so turn order stays stable as eligibility
   *  fluctuates. */
  readonly rrCursor?: number;
  /** Consecutive uncorroborated failures, with the last evidence. */
  readonly strikes?: Readonly<Record<string, WardenStrike>>;
  /** Demotion expiry. Absent or past means eligible again — that IS the
   *  fail-back under the fallback policy; there is no separate mechanism. */
  readonly demotedUntil?: Readonly<Record<string, string>>;
  readonly lastSelection?: WardenLastSelection;
  /** Set while EVERY configured account is ineligible, cleared on the next
   *  successful selection, so the caller can edge-trigger an exhaustion event. */
  readonly exhaustedSince?: string;
}

/**
 * What a second look should stay away from, so that it is a SECOND opinion: the login the ferret under study runs on (it is the
 * one most likely out of quota or the cause) and the account and model the last look ran on. The first is a rule: with no other
 * login eligible there is NO look ({@link WardenSelection} `nobodyElse`: the lead is told). The second is a preference: with no
 * other model eligible the look runs on the last one's model, and the choice says so (`relaxed`).
 */
export interface WardenRotation {
  /** The login of the ferret being looked at. */
  readonly ownLogin?: string;
  /** The account and model the last look used: neither is used twice in a row while another is eligible. */
  readonly last?: { readonly agent: string; readonly model?: string };
}

export interface WardenSelectionInput {
  readonly accounts: readonly (WardenAccount | string)[];
  readonly failover?: Partial<WardenFailoverConfig>;
  /** Accounts actually installed on this host right now. */
  readonly installedAgents: readonly string[];
  readonly usage: readonly WardenAccountHealth[];
  readonly state: WardenFailoverState;
  readonly nowMs: number;
  /** Accounts that already failed to start this spawn: skipped, so the next login gets its turn now. */
  readonly excluded?: ReadonlySet<string>;
  /** Rotation for a second look: see {@link WardenRotation}. Absent: the order and the policy decide alone, as before. */
  readonly rotation?: WardenRotation;
}

export type WardenSelection =
  | {
      readonly exhausted: false;
      readonly account: WardenAccount;
      /** State carrying the new cursor and last selection, exhaustion cleared. */
      readonly state: WardenFailoverState;
      readonly reason: WardenSelectionReason;
      /** Why each skipped account was skipped. */
      readonly skipped: Readonly<Record<string, string>>;
      /** Sentences for a rotation preference that could not be kept because no other account was eligible. */
      readonly relaxed?: readonly string[];
    }
  | {
      readonly exhausted: true;
      readonly state: WardenFailoverState;
      readonly reasons: Readonly<Record<string, string>>;
      /** Set when the only eligible logins are the ferret's own: no look is started on it, and its lead is told. */
      readonly nobodyElse?: true;
    };

/** The failover knobs with defaults applied. */
export function effectiveFailoverConfig(failover?: Partial<WardenFailoverConfig>): WardenFailoverConfig {
  return { ...DEFAULT_WARDEN_FAILOVER, ...failover };
}

/** The effective ordered account list: string shorthand expanded, blanks
 *  dropped, deduped by name keeping the FIRST occurrence and its model. */
export function normalizeWardenAccounts(entries: readonly (WardenAccount | string)[]): readonly WardenAccount[] {
  const accounts: WardenAccount[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const candidate = typeof entry === 'string' ? { agent: entry } : entry;
    const agent = candidate.agent?.trim();
    if (agent === undefined || agent === '' || seen.has(agent)) continue;
    seen.add(agent);
    accounts.push({ agent, ...(candidate.model === undefined ? {} : { model: candidate.model }) });
  }
  return accounts;
}

/** Is this account currently demoted? */
export function isDemoted(state: WardenFailoverState, agent: string, nowMs: number): boolean {
  const until = instantMs(state.demotedUntil?.[agent]);
  return until !== undefined && until > nowMs;
}

/**
 * Why an account is ineligible right now, or `undefined` when it is eligible.
 *
 * Loose usability on purpose: a warden spawn is cheap and backstopped by the
 * launch preflight, so an account the feed has not scored (a freshly added one,
 * a feed outage) must stay reachable.
 */
export function ineligibilityReason(
  account: WardenAccount,
  input: Pick<WardenSelectionInput, 'installedAgents' | 'usage' | 'state' | 'nowMs'>,
): string | undefined {
  // An EMPTY inventory is not evidence against anyone: it means the inventory
  // is unreadable, and skipping every account on that basis would disable
  // supervision exactly when the feed is blind too. Only a non-empty listing
  // that omits the account condemns it.
  if (input.installedAgents.length > 0 && !input.installedAgents.includes(account.agent)) {
    return 'not installed on this host';
  }
  // The classification is the usage module's — one table, so a condition it learns to recognise can
  // never be one the warden silently keeps accepting. Only the wording is warden's own.
  const health = input.usage.find(item => item.agent === account.agent);
  switch (accountHealthProblem(health)) {
    case 'auth':
      return 'credentials rejected (usage feed)';
    case 'unavailable': {
      const cause = health?.unavailableReason?.replaceAll('_', ' ') ?? 'provider';
      const retry = health?.retryAt === undefined ? '' : `; retry after ${isoFromMs(health.retryAt)}`;
      return `provider unavailable: ${cause}${retry} (usage feed)`;
    }
    case 'at-limit':
      return 'at its usage limit (usage feed)';
    default:
      break;
  }
  const demotedUntil = input.state.demotedUntil?.[account.agent];
  if (isDemoted(input.state, account.agent, input.nowMs)) return `demoted until ${demotedUntil}`;
  return undefined;
}

/**
 * Pick the account for the NEXT warden spawn. Eligibility is recomputed every
 * call, so fail-back is automatic: the moment a preferred account leaves
 * demotion, the fallback policy returns to it.
 */
export function selectWardenAccount(input: WardenSelectionInput): WardenSelection {
  const accounts = normalizeWardenAccounts(input.accounts);
  const { policy } = effectiveFailoverConfig(input.failover);
  const reasons: Record<string, string> = {};
  const eligible: { readonly index: number; readonly account: WardenAccount }[] = [];

  for (const [index, account] of accounts.entries()) {
    const reason = input.excluded?.has(account.agent)
      ? 'failed to start a moment ago'
      : ineligibilityReason(account, input);
    if (reason === undefined) eligible.push({ index, account });
    else reasons[account.agent] = reason;
  }

  const kept = rotationCandidates(eligible, input.rotation, reasons);
  const first = kept.pool[0];
  // Not a failure of any account: every login that could look is the ferret's own, so nothing is started and nothing is struck.
  if (first === undefined && input.rotation?.ownLogin !== undefined && eligible.length > 0)
    return { exhausted: true, nobodyElse: true, reasons, state: input.state };
  if (first === undefined) {
    return {
      exhausted: true,
      reasons,
      state: { ...input.state, exhaustedSince: input.state.exhaustedSince ?? isoFromMs(input.nowMs) },
    };
  }

  const chosen =
    (policy === 'round_robin' ? nextRotation(accounts.length, kept.pool, input.state.rrCursor) : undefined) ?? first;
  const { index, account } = chosen;
  const reason: WardenSelectionReason =
    policy === 'round_robin' || kept.narrowed ? 'rotation' : index === 0 ? 'preferred' : 'failover';

  const { exhaustedSince: _cleared, ...carried } = input.state;
  return {
    exhausted: false,
    account,
    state: {
      ...carried,
      ...(policy === 'round_robin' ? { rrCursor: index } : {}),
      lastSelection: { agent: account.agent, policy, at: isoFromMs(input.nowMs), reason },
    },
    reason,
    skipped: reasons,
    ...(kept.relaxed.length === 0 ? {} : { relaxed: kept.relaxed }),
  };
}

const SAME_MODEL = 'no other model was eligible, so the look runs on the model of the last one';

/** Whether an account is the one a second look should not use again: the same login, or the same model. */
function sameAsLast(account: WardenAccount, last: NonNullable<WardenRotation['last']>): boolean {
  return account.agent === last.agent || (account.model !== undefined && account.model === last.model);
}

/**
 * The eligible accounts a second look may use, in the owner's list order (the cheap one first is the owner's order). The ferret's own
 * login is always left out; the account or model of the last look is left out while another account is eligible, else the look keeps
 * the last model and says so.
 */
function rotationCandidates<T extends { readonly account: WardenAccount }>(
  eligible: readonly T[],
  rotation: WardenRotation | undefined,
  reasons: Record<string, string>,
): { readonly pool: readonly T[]; readonly narrowed: boolean; readonly relaxed: readonly string[] } {
  if (rotation === undefined) return { pool: eligible, narrowed: false, relaxed: [] };
  const own = (entry: T): boolean => rotation.ownLogin !== undefined && entry.account.agent === rotation.ownLogin;
  const again = (entry: T): boolean => rotation.last !== undefined && sameAsLast(entry.account, rotation.last);
  const tiers: readonly { readonly pool: readonly T[]; readonly relaxed: readonly string[] }[] = [
    { pool: eligible.filter(entry => !own(entry) && !again(entry)), relaxed: [] },
    {
      // another account on the model of the last look, before the very account of the last look
      pool: eligible.filter(entry => !own(entry) && entry.account.agent !== rotation.last?.agent),
      relaxed: [SAME_MODEL],
    },
    { pool: eligible.filter(entry => !own(entry)), relaxed: [SAME_MODEL] },
  ];
  const tier = tiers.find(each => each.pool.length > 0) ?? { pool: [], relaxed: [] };
  for (const entry of eligible) {
    if (tier.pool.includes(entry)) continue;
    reasons[entry.account.agent] = own(entry)
      ? 'the login of the ferret being looked at'
      : 'the account of the last look (never twice in a row)';
  }
  return { pool: tier.pool, narrowed: tier.pool.length !== eligible.length, relaxed: tier.relaxed };
}

/** Scan the FULL configured list starting after the cursor, wrapping, and take
 *  the first eligible entry. Anchoring on configured positions rather than the
 *  eligible sublist keeps every account's turn stable as others drop out. */
function nextRotation<T extends { readonly index: number }>(
  total: number,
  eligible: readonly T[],
  cursor: number | undefined,
): T | undefined {
  const byIndex = new Map(eligible.map(entry => [entry.index, entry]));
  const from = typeof cursor === 'number' && Number.isFinite(cursor) ? Math.trunc(cursor) : -1;
  return Array.from({ length: total }, (_unused, step) => (((from + step + 1) % total) + total) % total)
    .map(index => byIndex.get(index))
    .find(entry => entry !== undefined);
}

/** Evidence classes a spawn failure can carry. `quota`, `auth` and `provider`
 *  are corroborated at the source and demote in ONE strike; `generic` is raw
 *  and needs `failureThreshold` consecutive strikes. */
export type WardenFailureKind = 'quota' | 'auth' | 'provider' | 'generic';

/** Classify a launch failure by its message. The launch preflight throws
 *  distinctive wording for each corroborated class; anything else is generic. */
export function classifyWardenFailure(message: string): WardenFailureKind {
  if (/at its usage limit/i.test(message)) return 'quota';
  if (/credentials were rejected|auth failure/i.test(message)) return 'auth';
  if (/provider is unavailable|provider unavailable/i.test(message)) return 'provider';
  return 'generic';
}

export interface WardenFailureRecord {
  readonly state: WardenFailoverState;
  /** True when this failure crossed the threshold and demoted the account. */
  readonly demoted: boolean;
  readonly strikes: number;
}

/** Record a spawn failure against the ACCOUNT, never against the target
 *  session. Punishing the target is what starved suspect sessions one by one. */
export function recordWardenFailure(
  state: WardenFailoverState,
  agent: string,
  kind: WardenFailureKind,
  reason: string,
  nowMs: number,
  failover?: Partial<WardenFailoverConfig>,
): WardenFailureRecord {
  const { failureThreshold, cooldownMinutes } = effectiveFailoverConfig(failover);
  const at = isoFromMs(nowMs);
  const count = (state.strikes?.[agent]?.count ?? 0) + 1;
  const threshold = Math.max(1, Math.floor(failureThreshold));
  const demoted = kind !== 'generic' || count >= threshold;
  const next: WardenFailoverState = {
    ...state,
    strikes: { ...state.strikes, [agent]: { count, lastAt: at, lastReason: reason } },
    ...(demoted
      ? {
          demotedUntil: {
            ...state.demotedUntil,
            [agent]: isoFromMs(nowMs + Math.max(0, cooldownMinutes) * 60_000),
          },
        }
      : {}),
  };
  return { state: next, demoted, strikes: count };
}

/** A successful spawn clears the account's strikes and any demotion — it
 *  evidently works. */
export function recordWardenSuccess(state: WardenFailoverState, agent: string): WardenFailoverState {
  if (state.strikes?.[agent] === undefined && state.demotedUntil?.[agent] === undefined) return state;
  const strikes = { ...state.strikes };
  const demotedUntil = { ...state.demotedUntil };
  delete strikes[agent];
  delete demotedUntil[agent];
  return { ...state, strikes, demotedUntil };
}

export interface WardenRestoration {
  readonly agent: string;
  readonly how: 'feed' | 'cooldown';
}

/**
 * Clear demotions the usage feed positively contradicts, and prune demotions
 * whose cooldown has elapsed.
 *
 * A confirmed-healthy account is restored immediately, so a quota window that
 * resets early never waits out an unrelated cooldown timer. Expired demotions
 * are already inert; pruning them keeps the state and the status honest.
 */
export function reconcileDemotions(
  state: WardenFailoverState,
  usage: readonly WardenAccountHealth[],
  nowMs: number,
): { readonly state: WardenFailoverState; readonly restored: readonly WardenRestoration[] } {
  const demoted = Object.entries(state.demotedUntil ?? {});
  if (demoted.length === 0) return { state, restored: [] };

  const health = new Map(usage.map(item => [item.agent, item]));
  const restored: WardenRestoration[] = [];
  const demotedUntil = { ...state.demotedUntil };
  const strikes = { ...state.strikes };

  for (const [agent, until] of demoted) {
    const account = health.get(agent);
    if (confirmedUsableAccount(account) && usableAccount(account)) {
      delete demotedUntil[agent];
      delete strikes[agent];
      restored.push({ agent, how: 'feed' });
      continue;
    }
    const expiry = instantMs(until);
    if (expiry === undefined || expiry <= nowMs) {
      delete demotedUntil[agent];
      // The strike count goes with the demotion it produced. `failureThreshold`
      // means "consecutive failures before a demotion", and a served cooldown
      // IS the punishment — leaving the count at the threshold would put the
      // account one failure from re-demotion forever, quietly turning every
      // threshold above one into a one-strike rule after the first offence.
      delete strikes[agent];
      restored.push({ agent, how: 'cooldown' });
    }
  }

  return restored.length === 0 ? { state, restored } : { state: { ...state, demotedUntil, strikes }, restored };
}
