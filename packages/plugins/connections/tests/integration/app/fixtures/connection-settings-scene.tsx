/**
 * SETTINGS › CONNECTION on one fake page: the real tab (`buildConnectionsApp(...).settings.connection`) over a fake machine
 * client, with a real `ConnectionStatsLog` fed what a session would report. Fake data throughout; nothing talks to a machine.
 *
 * `?stats=off` builds the tab with no stats source (the tab as it was before it held the figures), for the "before" pictures.
 */
import { noteClientDaemon } from '@ferretry/app/testing/settings-shell';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { buildConnectionsApp } from '../../../../app/index.ts';
import { CarrierPreferenceStore } from '../../../../app/lib/carrier-preference.ts';
import { chooseConnection } from '../../../../app/lib/connection.ts';
import { ConnectionStatsLog } from '../../../../app/lib/connection-stats.ts';
import manifest from '../../../../manifest.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const statsOn = params.get('stats') !== 'off';

const DAEMON = `fy_daemon_${'A'.repeat(43)}`;
const clock = { at: 10_000_000 };
const log = new ConnectionStatsLog({ now: () => clock.at, drops: { snapshot: () => [] } });
for (let index = 0; index < 24; index += 1) {
  log.pinged(DAEMON, 'relay');
  if (index % 20 !== 7) {
    const ms = 160 + ((index * 37) % 60);
    clock.at += ms;
    log.ponged(DAEMON, 'relay', ms);
    clock.at += 5_000 - ms;
  } else clock.at += 5_000;
}
log.carried(DAEMON, 'relay', 'in', 38_400);
log.carried(DAEMON, 'relay', 'out', 2_100);

const client = {
  call: async (route: string) => (route === 'GET /v1/carriers' ? { carriers: [] } : undefined),
  subscribe: () => () => undefined,
} as unknown as PluginClient;
noteClientDaemon(client, DAEMON);

// One stable answer: the tab reads it through a store, and a fresh object per read would never settle.
const heard = chooseConnection([
  { method: { kind: 'relay', relayUrl: 'https://relay.example', operator: 'hosted' }, reachable: true },
]);
const measuring = { choice: () => heard, subscribe: () => () => undefined };
const Tab = buildConnectionsApp({ manifest, client }, measuring, new CarrierPreferenceStore(), {
  webrtc: undefined,
  tunnelSwitch: undefined,
  ...(statsOn ? { stats: log } : {}),
} as never).settings.connection;

createRoot(document.getElementById('root') as HTMLElement).render(
  <main style={{ padding: 16, maxWidth: 640 }}>{createElement(Tab)}</main>,
);
