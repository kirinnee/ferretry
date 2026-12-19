/**
 * Info's three panels: the menu row on `ferrets.menu` that brings the tab on screen, and the two tabs themselves on
 * `ferret.side`, filed under Setup (`ferret-info`: what this ferret is; `ferret-runtime`: what it runs as). The shell hands
 * a panel its `subject`, the ferret id.
 */

import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import { InfoMenuRow, InfoOverviewTab, InfoRuntimeTab } from '../features/info/ferret-info.tsx';
import type { LiveFerretsClient } from '../lib/client.ts';
import '../features/info/info.css';
import '../features/restart-outdated/restart-outdated.css';

export function createInfoPanel(client: LiveFerretsClient): AppComponent<PanelProps> {
  return function InfoMenuPanel({ subject }: PanelProps) {
    if (subject === undefined) return null;
    return <InfoMenuRow client={client} ferretId={subject} key={subject} />;
  };
}

export function createInfoOverviewPanel(client: LiveFerretsClient): AppComponent<PanelProps> {
  return function InfoOverviewPanel({ subject }: PanelProps) {
    if (subject === undefined) return null;
    return <InfoOverviewTab client={client} ferretId={subject} key={subject} />;
  };
}

export function createInfoRuntimePanel(client: LiveFerretsClient): AppComponent<PanelProps> {
  return function InfoRuntimePanel({ subject }: PanelProps) {
    if (subject === undefined) return null;
    return <InfoRuntimeTab client={client} ferretId={subject} key={subject} />;
  };
}
