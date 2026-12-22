/** Everything the views take from the app shell: this daemon's client, its id, the screens' addresses and the clock. */
import { DaemonCallError, useOptionalRouter } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useMemo } from 'react';

export { DaemonCallError };

/** What a view reads and writes through: this daemon's client, already guarded by the inventory. */
export type UsageClient = Pick<PluginClient, 'call'>;
export type DaemonId = string;
export interface DaemonConnection {
  readonly daemonId: DaemonId;
}
export interface DaemonSessionScope extends DaemonConnection {
  readonly sessionId: string;
}
export type InsightsView = 'overview' | 'query';

export const THIS_MACHINE_NAME = 'this machine';

/** The same object while the daemon is the same: the feed store joins its poll keyed on it. */
export function useDaemonConnection(): DaemonConnection {
  const route = useOptionalRouter()?.route;
  const id = (route !== undefined && 'daemon' in route ? route.daemon : undefined) ?? 'this-daemon';
  return useMemo(() => ({ daemonId: id }), [id]);
}

export const daemonSessionScope = (daemon: DaemonConnection, sessionId: string): DaemonSessionScope => {
  if (sessionId.trim() === '') throw new Error('sessionId must not be empty');
  return { daemonId: daemon.daemonId, sessionId };
};

const base = (id: DaemonId): string => `/d/${encodeURIComponent(id)}`;
export const daemonInsightsPath = (id: DaemonId): string => `${base(id)}/insights`;
export const daemonInsightsQueryPath = (id: DaemonId, query?: string | null): string =>
  `${base(id)}/insights/query${query?.trim() ? `?q=${encodeURIComponent(query.trim())}` : ''}`;
export const daemonFerretPath = (id: DaemonId, ferretId: string): string =>
  `${base(id)}/ferrets/${encodeURIComponent(ferretId)}/chat`;

/** The browser's own clock, read here only so a view can take it as a prop and a test drive it by hand. */
export const browserClock = {
  now: (): Date => new Date(globalThis.performance.timeOrigin + globalThis.performance.now()),
  after: (run: () => void, ms: number): (() => void) => {
    const handle = globalThis.setTimeout(run, ms);
    return () => globalThis.clearTimeout(handle);
  },
  every: (run: () => void, ms: number): (() => void) => {
    const handle = globalThis.setInterval(run, ms);
    return () => globalThis.clearInterval(handle);
  },
} as const;
