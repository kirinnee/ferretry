import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { LoginsApi, LoginView } from '@ferretry/plugin-logins/contract';
import { instantFromEpochMs } from '@ferretry/std';
import type { PaneLimitView, UsageFeedView } from '../../../contract/index.ts';
import type { Quota } from '../quota/index.ts';
import { percentOf, providerFields, resetAtOf } from '../quota/overlay.ts';
import { type FeedRow, renderMetrics } from './metrics.ts';

/** How long one reading of the logins is served; a login coming or going invalidates it at once. */
const REFRESH_MS = 300_000;

/** One row per login, from what Logins already knows plus what a live pane proves: no probe of its own. */
function rowOf(login: LoginView, pane: PaneLimitView | undefined): FeedRow {
  // `checking` has not concluded, so it states nothing about availability.
  const known = login.status.word !== 'checking';
  const signedIn = login.status.word === 'ready' || login.status.word === 'refresh_due';
  const { fiveHour, weekly, provider } = login.usage;
  const five = percentOf(fiveHour);
  const week = percentOf(weekly);
  let reason: FeedRow['unavailableReason'];
  // A pane that says a signed-in login is spent outranks a feed that has not noticed; a rejected one stays an auth problem.
  if (!signedIn) reason = 'auth';
  else if (pane?.spend === true) reason = 'spend_limit';
  const { balance, spendUsd } = provider === undefined ? {} : providerFields(provider);
  return {
    agent: login.id,
    ok: known,
    ...(known
      ? {
          authOk: signedIn,
          availability: reason === undefined ? 'available' : 'unavailable',
          unavailable: reason !== undefined,
          unavailableReason: reason,
          atLimit:
            five === 100 || week === 100 || (provider?.via === 'endpoint' && provider.exhausted) || pane !== undefined,
          retryAt: signedIn ? pane?.retryAt : undefined,
        }
      : {}),
    fiveHourPercent: five,
    weeklyPercent: week,
    fiveHourResetAt: resetAtOf(fiveHour),
    weeklyResetAt: resetAtOf(weekly),
    balance,
    spendUsd,
  };
}

/** The limits live panes prove, by login; where several prove one, no reset time outranks a timed one, then the latest wins. */
async function paneLimitsOf(ferrets: Pick<FerretsApi, 'paneLimits'>, nowMs: number): Promise<readonly PaneLimitView[]> {
  // A Ferrets that cannot say proves no limit: pane evidence only adds a limit the provider's reading did not show.
  const evidence = (await ferrets.paneLimits?.().catch(() => undefined)) ?? [];
  const kept = new Map<string, PaneLimitView>();
  for (const { login, runtime, notice, spend, retryAt } of evidence) {
    const owner = login ?? runtime;
    if (owner === undefined || (retryAt !== undefined && retryAt <= nowMs)) continue;
    const key = `${login === undefined ? 'runtime' : 'login'}:${owner}`;
    const before = kept.get(key);
    const outranks = before?.retryAt !== undefined && (retryAt === undefined || retryAt > before.retryAt);
    if (before === undefined || outranks) {
      kept.set(key, { ...(login !== undefined ? { login } : { runtime }), notice, spend, retryAt });
    }
  }
  return [...kept.values()];
}

export function buildFeed(deps: {
  readonly kernel: KernelPorts;
  readonly logins: LoginsApi;
  readonly ferrets: Pick<FerretsApi, 'paneLimits'>;
  readonly quota: Quota;
}) {
  const { kernel, logins, ferrets, quota } = deps;
  const nowMs = (): number => kernel.clock.nowMs();
  const paneLimits = async () => await paneLimitsOf(ferrets, nowMs());

  let snapshot: { readonly at: number; readonly rows: readonly FeedRow[] } | undefined;
  let invalidated = false;
  let invalidations = 0;
  let retryAfter = 0;
  let reading: Promise<void> | undefined;

  async function readRows(): Promise<readonly FeedRow[] | undefined> {
    try {
      const list = (await logins.list()).logins;
      const panes = new Map(
        (await paneLimits()).flatMap(pane => (pane.login === undefined ? [] : [[pane.login, pane]])),
      );
      return list.map(login => rowOf(login, panes.get(login.id)));
    } catch {
      return undefined;
    }
  }

  async function refresh(): Promise<void> {
    const seen = invalidations;
    const rows = await readRows();
    // A failed read keeps the last good snapshot and waits a full period; it is not evidence the fleet lost its logins.
    if (rows === undefined) retryAfter = nowMs() + REFRESH_MS;
    else {
      snapshot = { at: nowMs(), rows };
      invalidated = false;
      retryAfter = 0;
    }
    // A login that moved while this read was in flight is not in it: the next read must probe again.
    if (invalidations !== seen) {
      invalidated = true;
      retryAfter = 0;
    }
  }

  /** The rows with each login's latest provider reading laid over them. Never asks a provider anything. */
  async function rows(): Promise<readonly FeedRow[]> {
    const now = nowMs();
    const fresh = snapshot !== undefined && !invalidated && now >= snapshot.at && now - snapshot.at < REFRESH_MS;
    if (!fresh && now >= retryAfter) {
      reading ??= refresh().finally(() => {
        reading = undefined;
      });
      await reading;
    }
    return (snapshot?.rows ?? []).map(row => {
      const provider = quota.overlay(row.agent);
      return provider === undefined ? row : { ...row, ...providerFields(provider) };
    });
  }

  return {
    paneLimits,
    /** A watcher is a screen polling the feed: it first lets the due provider quotas be read. */
    async view({ watched }: { readonly watched: boolean }): Promise<UsageFeedView> {
      if (watched) await quota.watch();
      const accounts = await rows();
      return {
        at: snapshot === undefined ? undefined : instantFromEpochMs(snapshot.at),
        stale: snapshot === undefined,
        accounts: accounts.map(({ ok: _ok, ...row }) => row),
      };
    },
    /** `GET /usage`: for a reader nobody is behind. */
    async document() {
      const accounts = await rows();
      return { at: snapshot?.at ?? 0, ready: snapshot !== undefined, accounts };
    },
    /** `GET /metrics`. */
    async metrics(): Promise<string> {
      const read = await rows();
      return renderMetrics(snapshot === undefined ? undefined : { at: snapshot.at, rows: read }, nowMs());
    },
    invalidate(): void {
      invalidations += 1;
      invalidated = true;
      retryAfter = 0;
    },
  };
}
