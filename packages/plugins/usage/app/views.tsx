/**
 * THE VIEWS THE MANIFEST DECLARES, composed from today's components: the Insights screens (`insights`,
 * `insights-query`), the list-row quota (`ferrets.list-row-mark:quota`), a ferret's own insights (`ferret.side:insights`) and the
 * three Settings tabs (`budgets`, `model-pricing`, `performance`). Each takes the daemon's client the shell built the
 * half with; none reaches a daemon any other way.
 */
import { type BackgroundRead, useOptionalRouter, viewerZoneName } from '@ferretry/app';
import type { ComposerAccount } from '@ferretry/plugin-conversation/contract';
import { createElement, type ReactNode, useMemo } from 'react';
import { GlobalAnalyticsPage } from './features/analytics/global-analytics-page.tsx';
import { MachineLeft, useToolsWithBlock } from './features/status/machine-left.tsx';
import { checkLoginOn, fetchBurn, fetchLogins, StatusSection } from './features/status/status-section.tsx';
import { SessionAnalyticsSurface } from './features/analytics/session-analytics-surface.tsx';
import { BudgetsSettings } from './features/settings/budgets-settings.tsx';
import { PerformanceSettings } from './features/settings/performance-settings.tsx';
import { PricingSettings } from './features/settings/pricing-settings.tsx';
import { useUsage } from './hooks/use-usage.ts';
import type { PerformanceRecorder } from './lib/performance/recorder.ts';
import type { DaemonUsageStore } from './lib/usage-store.ts';
import { type InsightsView, type UsageClient, useDaemonConnection } from './shell.ts';
import { InsightsFrame } from './shell/insights-frame.tsx';
import { ComposerQuota } from './shell/composer-quota.tsx';
import { QuotaReadout, quotaChip } from './shell/quota-readout.tsx';
import { FerretUsageInfoPanel } from './shell/info-usage.tsx';

export { FerretUsageInfoPanel };

const noNavigate = (): void => undefined;

/** `insights` and `insights-query`: Insights inside its frame, on the page the address names. */
export function InsightsScreen({ client, view }: { readonly client: UsageClient; readonly view: InsightsView }) {
  const connection = useDaemonConnection();
  const navigate = useOptionalRouter()?.navigate ?? noNavigate;
  return (
    <InsightsFrame current="insights" daemonId={connection.daemonId} onNavigate={to => navigate(to)}>
      <GlobalAnalyticsPage connection={connection} client={client} view={view} onNavigate={to => navigate(to)} />
    </InsightsFrame>
  );
}

/** `status`: what is LEFT on this computer's logins (Insights is what was used). */
export function StatusScreen({ client }: { readonly client: UsageClient }) {
  const connection = useDaemonConnection();
  const request = useMemo(() => (_connection: unknown, call?: BackgroundRead) => fetchLogins(client, call), [client]);
  const check = useMemo(() => (_connection: unknown, loginId: string) => checkLoginOn(client, loginId), [client]);
  const readBurn = useMemo(() => () => fetchBurn(client), [client]);
  const [toolsWithBlock, tellShown] = useToolsWithBlock();
  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-y-auto px-4 pb-8 pt-3 sm:px-5" data-screen="status">
      <div className="grid w-full max-w-[760px] grid-cols-[minmax(0,1fr)] content-start gap-4">
        <div className="grid gap-1">
          <h1 className="m-0 font-display text-xl font-semibold text-fg">Status</h1>
          <p className="m-0 text-meta text-muted">What do you have left? Insights shows what you used.</p>
        </div>
        <StatusSection
          checkLogin={check}
          connection={connection}
          events={client}
          now={() => new Date()}
          readBurn={readBurn}
          request={request}
          timeZone={viewerZoneName()}
          besideOthers={toolsWithBlock.size > 0}
        />
        <MachineLeft daemon={connection.daemonId} onShown={tellShown} shown={toolsWithBlock.size > 0} />
      </div>
    </div>
  );
}

/** `ferret.side:insights`: what the ferret in view has cost so far. */
export function FerretInsightsPanel({ client, subject }: { readonly client: UsageClient; readonly subject?: string }) {
  const connection = useDaemonConnection();
  if (subject === undefined) return null;
  return createElement(SessionAnalyticsSurface, {
    connection,
    client,
    scope: { daemonId: connection.daemonId, sessionId: subject },
  });
}

/**
 * `ferrets.list-row-mark:quota`: the quota of the account a listed ferret runs on, on its row, from the daemon's cached
 * account feed (`GET /v1/usage`). The feed is keyed by LOGIN id, so Ferrets names the ferret's login (`login`) and
 * only that is looked up: never its runtime name (another login may carry the same word), a login the feed does not
 * carry draws nothing, never the account nearest its limit and never a confident 0% (unknown is not zero, and a
 * "quota —" on every API-key row would be noise).
 */
export function QuotaPanel({
  store,
  login,
  minPercent,
}: {
  readonly store: DaemonUsageStore;
  readonly login?: string;
  /** Draw nothing while both windows are under this percent (a row that only wants a chip when it matters). */
  readonly minPercent?: number;
}) {
  const connection = useDaemonConnection();
  useUsage(store, connection);
  const quota =
    login === undefined ? null : store.quotaFor(connection.daemonId, { state: {}, config: { agent: login } });
  if (minPercent !== undefined) {
    const chip = quotaChip(quota, minPercent);
    return chip === null ? null : createElement(QuotaReadout, { quota: chip, className: 'text-meta', showAge: false });
  }
  return createElement(QuotaReadout, { quota, className: 'text-meta' });
}

/**
 * `composer.tools:composer-quota`: the quota of the account THIS ferret runs on, on the composer's context row. Today's
 * composer read it from the session itself: the usage the ferret's monitor stamped, else the feed row of `config.agent`.
 * Conversation's composer hands both as `account` (`ComposerToolsProps`; `subject` is the ferret id, which no feed row
 * is named after). Without an account, or when the feed does not name it, it says "No usage data": the account nearest
 * its limit is not that ferret's, so it is never drawn as the composer's own (unknown is not a confident number). Until the feed's first
 * read answers it draws nothing, so the words do not flash before the numbers.
 */
export function ComposerQuotaPanel({
  store,
  account,
}: {
  readonly store: DaemonUsageStore;
  readonly account?: ComposerAccount;
}) {
  const connection = useDaemonConnection();
  const slice = useUsage(store, connection);
  // Not answered yet: no read has succeeded or failed. A failed read is an answer ("no usage data" is then true).
  const pending = slice.feed === null && slice.status !== 'error';
  const quota =
    account === undefined
      ? null
      : store.quotaFor(connection.daemonId, { state: account.usage ?? {}, config: { agent: account.agent } });
  return createElement(ComposerQuota, {
    quota,
    pending,
    ...(account?.agent === undefined ? {} : { login: account.agent }),
  });
}

export function BudgetsTab({ client }: { readonly client: UsageClient }): ReactNode {
  const connection = useDaemonConnection();
  return createElement(BudgetsSettings, { connection, client });
}

export function ModelPricingTab({ client }: { readonly client: UsageClient }): ReactNode {
  const connection = useDaemonConnection();
  return createElement(PricingSettings, { connection, client });
}

export function PerformanceTab({
  client,
  recorder,
}: {
  readonly client: UsageClient;
  readonly recorder: PerformanceRecorder;
}): ReactNode {
  const connection = useDaemonConnection();
  return createElement(PerformanceSettings, { connection, client, recorder });
}
