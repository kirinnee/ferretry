import { implementApp } from '@ferretry/kernel/manifest';
import { provideToShell, RELAY_CLOSE_CODES, RelaySessionError } from '@ferretry/app';
import { CORE, renderSettingsShellOf, settingsSurface } from '@ferretry/app/testing/settings-shell';
import { pairAgainView } from '../../../../app/features/carrier/pair-again-offer.tsx';
import { PAIR_AGAIN_AFTER_MS } from '../../../../app/features/connection/connection-copy.ts';
import { browserConnectionHealthEnvironment, DaemonConnectionHealth } from '../../../../app/lib/connection-health.ts';
import manifest from '../../../../manifest.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const RELAY = { kind: 'relay', url: 'https://relay.example' };
const health = new DaemonConnectionHealth(browserConnectionHealthEnvironment({ now: () => 0, schedule: () => () => undefined }), async () => undefined);
health.outage('ws', { failures: [], daemonAbsent: true, relaysNeverOpened: false });
const paired = { daemon: 'ws', machine: 'workshop-host', deviceId: 'dev', address: 'http://127.0.0.1:40245', carriers: [RELAY], pairedAt: 1, lastSelectedAt: 1 };
const snapshot = { daemons: [paired], selected: 'ws' };
const daemons = { snapshot: () => snapshot, subscribe: () => () => undefined };
const connections = {
  ...settingsSurface(manifest, {}),
  app: provideToShell(implementApp(manifest, { build: () => ({}) as never }), {
    device: { 'pair-again': pairAgainView(() => ({ health, now: () => PAIR_AGAIN_AFTER_MS, daemons: daemons as never })) },
  }),
};
window.history.replaceState({}, '', '/d/ws');
renderSettingsShellOf(
  [...CORE, connections],
  {
    answer: request => {
      if (request.path === '/v1/plugins') throw new RelaySessionError('Relay only — no daemon holds this rendezvous.', RELAY_CLOSE_CODES.daemonAbsent);
      return undefined;
    },
    carriers: [RELAY],
    remembered: params.has('kept'),
    openingGraceMs: 0,
  },
  document.getElementById('root') as HTMLElement,
);
