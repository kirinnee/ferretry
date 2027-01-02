/**
 * Account quota for a session, resolved from the two places a daemon publishes
 * it. Ported from kteam `ui/src/lib/usage.ts`, with the single-daemon
 * assumption removed.
 *
 * The two sources are not redundant:
 *
 *   1. `GET /v1/usage` — one row per login, from the one record the daemon keeps
 *      of each. Identical for every session on that login, and it says when its
 *      numbers were read.
 *   2. `state.usage*` — what a session's own monitor loop stamped on it. A copy
 *      with no time of its own, so its numbers never stand in front of (1): two
 *      ferrets on one login would show two different percents.
 *
 * (1) wins whenever it has the login. (2) adds the one thing it can know first,
 * that this ferret was just told "at limit", and is the answer alone only when
 * the feed does not name the login. When NEITHER has a record the answer
 * is `null`, and a caller must render "no data": zero percent is a claim the
 * daemon never made, and quota is exactly the readout a reader acts on.
 *
 * What changed for Ferretry: kteam kept ONE `Map<binary, UsageAccountView>`
 * for the whole app (`store.tsx:354`, `usage.ts:32-36`), because there was only
 * ever one daemon. Agent wrapper names are per-machine identifiers, not global
 * ones — two paired daemons both have a `claude` wrapper, at unrelated quota.
 * A shared index therefore serves one daemon's percentage under another's name,
 * so every feed value and every lookup here requires a `DaemonId` and there is
 * deliberately no agent-only public lookup to reach past it. The wire field is
 * also `agent` rather than kteam's `binary`.
 */

import type { ProviderQuotaBalance } from '@ferretry/plugin-logins/contract';
import { type UsageFeedView, UsageFeedViewSchema } from '../../contract/index.ts';
import type { DaemonId } from '../shell.ts';

/**
 * The usage a ferret's own monitor stamped onto its state, and the account (`agent`) it runs under: the two facts of a
 * ferret's view that a quota is resolved from. Structural, so whichever view carries them can be passed.
 */
interface QuotaState {
  readonly usageAuthOk?: boolean;
  readonly usage5hPercent?: number;
  readonly usageWeeklyPercent?: number;
  readonly usageAtLimit?: boolean;
  readonly usage5hResetAt?: number;
  readonly usageWeeklyResetAt?: number;
}
export interface QuotaSubject {
  readonly state: QuotaState;
  /** The login the quota is read for; a ferret with none is resolved from its own stamped usage alone. */
  readonly config: { readonly agent?: string | undefined };
}

/** One session's quota, normalized from whichever source supplied it. */
export interface ResolvedQuota {
  readonly fiveHourPercent?: number;
  readonly weeklyPercent?: number;
  readonly fiveHourResetAt?: number;
  readonly weeklyResetAt?: number;
  /** When THIS login's own reading was taken (an instant), when the daemon knows it. */
  readonly readAt?: string;
  readonly atLimit?: boolean;
  /** When the limit ends, when the daemon or the ferret was told. */
  readonly retryAt?: number;
  readonly authOk?: boolean;
  /** An environment login's prepaid credit, when its provider reports one. */
  readonly balance?: ProviderQuotaBalance;
  /** This month's equivalent cost from the daemon's transcripts, when no provider endpoint answers. */
  readonly spendUsd?: number;
  /** What the login is to the money (a plan or a key paid by use); absent when the daemon did not say. */
  readonly billing?: 'plan' | 'key';
}

/**
 * Fields whose presence proves the monitor loop has stamped this session.
 * Reset timestamps are deliberately excluded: a reset instant with no
 * percentage, limit or auth answer is not something a badge can render.
 */
const STATE_READOUT_FIELDS = ['usageAuthOk', 'usage5hPercent', 'usageWeeklyPercent', 'usageAtLimit'] as const;

const stateQuota = (state: QuotaState): ResolvedQuota | null => {
  if (!STATE_READOUT_FIELDS.some(field => state[field] !== undefined)) return null;
  return {
    fiveHourPercent: state.usage5hPercent,
    weeklyPercent: state.usageWeeklyPercent,
    fiveHourResetAt: state.usage5hResetAt,
    weeklyResetAt: state.usageWeeklyResetAt,
    atLimit: state.usageAtLimit,
    authOk: state.usageAuthOk,
  };
};

/** When the limit a ferret was told of ends: the latest refill of the windows it says are full; `undefined` when it names none. */
const stateLimitEnds = (state: QuotaState): number | undefined => {
  const ends = [
    [state.usage5hPercent, state.usage5hResetAt],
    [state.usageWeeklyPercent, state.usageWeeklyResetAt],
  ].flatMap(([percent, at]) => (percent !== undefined && percent >= 100 && at !== undefined ? [at] : []));
  return ends.length === 0 ? undefined : Math.max(...ends);
};

/** The feed's row, with the limit this ferret met when the row does not know of it yet. */
const withStateLimit = (row: ResolvedQuota, state: QuotaState): ResolvedQuota => {
  if (state.usageAtLimit !== true || row.atLimit === true) return row;
  const ends = stateLimitEnds(state);
  return { ...row, atLimit: true, ...(ends === undefined ? {} : { retryAt: ends }) };
};

/**
 * Does this quota carry anything worth rendering? A record an upstream knows
 * about but reports no usable numbers for is not a readout, and must not
 * occupy a badge that would then imply zero usage.
 */
export const hasReadout = (quota: ResolvedQuota | null): quota is ResolvedQuota => {
  if (quota === null) return false;
  return (
    quota.authOk === false ||
    quota.atLimit === true ||
    quota.fiveHourPercent !== undefined ||
    quota.weeklyPercent !== undefined ||
    quota.balance !== undefined ||
    quota.spendUsd !== undefined
  );
};

/**
 * Per-daemon account-quota feeds and the session lookup over them.
 *
 * Every method takes the `DaemonId` that owns the data. Serving a cached feed
 * to the wrong daemon is a correctness bug, not a stale readout, so the type
 * offers no way to ask for an agent without naming its daemon.
 */
export class DaemonUsageIndex {
  readonly #feeds = new Map<DaemonId, UsageFeedView>();
  readonly #accounts = new Map<DaemonId, ReadonlyMap<string, ResolvedQuota>>();

  /**
   * Stores one daemon's feed, rejecting a malformed response whole. A partial
   * feed is not a shorter feed: it would read as "this wrapper has no quota"
   * for every row that failed to parse, so the previous valid feed is kept and
   * the caller is told the read failed.
   */
  apply(daemonId: DaemonId, value: unknown): boolean {
    const parsed = UsageFeedViewSchema.safeParse(value);
    if (!parsed.success) return false;
    const accounts = new Map<string, ResolvedQuota>();
    for (const account of parsed.data.accounts) {
      accounts.set(account.agent, {
        fiveHourPercent: account.fiveHourPercent,
        weeklyPercent: account.weeklyPercent,
        fiveHourResetAt: account.fiveHourResetAt,
        weeklyResetAt: account.weeklyResetAt,
        ...(account.readAt === undefined ? {} : { readAt: account.readAt }),
        atLimit: account.atLimit,
        ...(account.retryAt === undefined ? {} : { retryAt: account.retryAt }),
        authOk: account.authOk,
        ...(account.balance === undefined ? {} : { balance: account.balance }),
        ...(account.spendUsd === undefined ? {} : { spendUsd: account.spendUsd }),
        ...(account.billing === undefined ? {} : { billing: account.billing }),
      });
    }
    this.#feeds.set(daemonId, parsed.data);
    this.#accounts.set(daemonId, accounts);
    return true;
  }

  /** One daemon's last valid feed, for its own staleness and age readouts. */
  feed(daemonId: DaemonId): UsageFeedView | undefined {
    return this.#feeds.get(daemonId);
  }

  /**
   * The quota to display for a session on this daemon, or `null` when nothing
   * is known about its wrapper. Callers MUST treat `null` as "no data" rather
   * than as zero.
   */
  quotaFor(daemonId: DaemonId, view: QuotaSubject): ResolvedQuota | null {
    const { agent } = view.config;
    const row = agent === undefined ? undefined : this.#accounts.get(daemonId)?.get(agent);
    return row === undefined ? stateQuota(view.state) : withStateLimit(row, view.state);
  }

  /** Drops one disconnected daemon's feed and leaves every other daemon's. */
  clearDaemon(daemonId: DaemonId): boolean {
    this.#accounts.delete(daemonId);
    return this.#feeds.delete(daemonId);
  }
}
