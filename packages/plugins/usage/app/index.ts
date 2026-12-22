import { daemonOfClient, provideToShell, useOptionalRouter } from '@ferretry/app';
import type { ComposerAccount, ComposerToolsProps } from '@ferretry/plugin-conversation/contract';
import type { FerretListRowMarkSlotProps } from '@ferretry/core-ferrets/contract';
import type { LoginMeterSlotProps } from '@ferretry/plugin-logins/contract';
import { implementApp, type PanelProps } from '@ferretry/kernel/manifest';
import { createElement, type ReactNode } from 'react';
import manifest from '../manifest.ts';
import { usageCommands } from './command-bar.ts';
import { GlobalAnalyticsPage } from './features/analytics/global-analytics-page.tsx';
import { SessionAnalyticsSurface } from './features/analytics/session-analytics-surface.tsx';
import { ContextActionsRow } from './features/context/context-actions-row.tsx';
import { ContextPanel } from './features/context/context-panel.tsx';
import { DeviceTimeZone } from './features/device-time-zone.tsx';
import { BudgetMeter, BudgetsSettings } from './features/settings/budgets-settings.tsx';
import { PerformanceSettings } from './features/settings/performance-settings.tsx';
import { PricingSettings } from './features/settings/pricing-settings.tsx';
import { observeLongTasks, PerformanceRecorder, recordingClient } from './lib/performance.ts';
import { DaemonUsageStore, daemonUsagePort, useUsage } from './lib/usage-store.ts';
import {
  type DaemonConnection,
  type InsightsView,
  THIS_MACHINE_NAME,
  type UsageClient,
  useDaemonConnection,
} from './shell.ts';
import { ComposerQuota } from './shell/composer-quota.tsx';
import { FerretUsageInfoPanel } from './shell/info-usage.tsx';
import { InsightsFrame } from './shell/insights-frame.tsx';
import { QuotaReadout, quotaChip } from './shell/quota-readout.tsx';
import { SpendTodayPanel } from './shell/spend-today.tsx';

const noNavigate = (): void => undefined;

/** `insights` and `insights-query`: Insights inside its frame, on the page the address names. */
function InsightsScreen({ client, view }: { readonly client: UsageClient; readonly view: InsightsView }) {
  const connection = useDaemonConnection();
  const navigate = useOptionalRouter()?.navigate ?? noNavigate;
  const page = createElement(GlobalAnalyticsPage, { connection, client, view, onNavigate: navigate });
  return createElement(InsightsFrame, {
    current: 'insights',
    daemonId: connection.daemonId,
    onNavigate: navigate,
    // biome-ignore lint/correctness/noChildrenProp: this file has no JSX and the frame takes children as a required prop
    children: page,
  });
}

/**
 * `ferrets.list-row-mark:quota`: the quota of the LOGIN a listed ferret runs on, from the daemon's cached feed. A login
 * the feed does not carry draws nothing: never another account's number, never a confident 0%.
 */
function QuotaPanel({
  store,
  login,
  minPercent,
}: {
  readonly store: DaemonUsageStore;
  readonly login?: string;
  readonly minPercent?: number;
}) {
  useUsage(store);
  const quota = login === undefined ? null : store.quotaFor(login);
  const shown = minPercent === undefined ? quota : quotaChip(quota, minPercent);
  return minPercent !== undefined && shown === null
    ? null
    : createElement(QuotaReadout, { quota: shown, className: 'text-meta' });
}

/** `composer.tools:composer-quota`: the quota of the account THIS ferret runs on; nothing until the feed first answers. */
function ComposerQuotaPanel({
  store,
  account,
}: {
  readonly store: DaemonUsageStore;
  readonly account?: ComposerAccount;
}) {
  const slice = useUsage(store);
  const pending = slice.feed === null && slice.status !== 'error';
  const quota = account === undefined ? null : store.quotaFor(account.agent, account.usage ?? {});
  return createElement(ComposerQuota, { quota, pending });
}

/** The stores each machine's half holds, so forgetting a machine empties what this browser kept of its usage. */
const held = new Map<string, DaemonUsageStore>();

const half = implementApp(manifest, {
  build: ({ client: shellClient }) => {
    const recorder = new PerformanceRecorder({ now: () => globalThis.performance.now() });
    observeLongTasks(recorder);
    const client = recordingClient(shellClient, recorder);
    const usage = new DaemonUsageStore(daemonUsagePort(client));
    const daemon = daemonOfClient(shellClient);
    if (daemon !== undefined) held.set(daemon, usage);
    return {
      screens: {
        insights: () => createElement(InsightsScreen, { client, view: 'overview' }),
        'insights-query': () => createElement(InsightsScreen, { client, view: 'query' }),
      },
      panels: {
        quota: (props: PanelProps & Partial<FerretListRowMarkSlotProps>) =>
          createElement(QuotaPanel, {
            store: usage,
            ...(typeof props.login === 'string' ? { login: props.login } : {}),
            ...(typeof props.minPercent === 'number' ? { minPercent: props.minPercent } : {}),
          }),
        'composer-quota': (props: PanelProps & Partial<ComposerToolsProps>) =>
          createElement(ComposerQuotaPanel, {
            store: usage,
            ...(props.account === undefined ? {} : { account: props.account }),
          }),
        usage: ({ subject }) =>
          createElement(FerretUsageInfoPanel, { client, store: usage, ...(subject === undefined ? {} : { subject }) }),
        'spend-today': () => createElement(SpendTodayPanel, { client }),
        'login-budget': (props: PanelProps & Partial<LoginMeterSlotProps>) =>
          props.budget === undefined
            ? null
            : createElement(BudgetMeter, { budget: props.budget, machineName: props.machineName ?? THIS_MACHINE_NAME }),
        context: ({ subject }) => createElement(ContextPanel, { client, subject }),
        'context-row': props => createElement(ContextActionsRow, props),
        insights: ({ subject }) => (subject === undefined ? null : createElement(FerretInsights, { client, subject })),
      },
      settings: {
        budgets: () =>
          createElement(Tab, { render: connection => createElement(BudgetsSettings, { connection, client }) }),
        'model-pricing': () =>
          createElement(Tab, { render: connection => createElement(PricingSettings, { connection, client }) }),
        performance: () =>
          createElement(Tab, {
            render: connection => createElement(PerformanceSettings, { connection, client, recorder }),
          }),
      },
    };
  },
});

/** `ferret.side:insights`: what the ferret in view has cost so far. */
function FerretInsights({ client, subject }: { readonly client: UsageClient; readonly subject: string }) {
  const connection = useDaemonConnection();
  return createElement(SessionAnalyticsSurface, {
    connection,
    client,
    scope: { daemonId: connection.daemonId, sessionId: subject },
  });
}

/** A Settings tab: its page, given this daemon's connection. */
function Tab({ render }: { readonly render: (connection: DaemonConnection) => ReactNode }) {
  return render(useDaemonConnection());
}

export default provideToShell(half, {
  commands: usageCommands,
  forget: (daemon: string) => {
    held.get(daemon)?.clear();
    held.delete(daemon);
  },
  background: { 'device-time-zone': DeviceTimeZone },
});
