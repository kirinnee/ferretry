/** THROWAWAY (website pictures, ROUND 5): segment 4. The REAL StepUpDialog (the passkey prompt for adding a device) the way the app draws it on a
 * phone: a sheet at the bottom of the screen over the dimmed Settings page for adding a device (the REAL surface, made-up devices).
 * ?alone=1 draws no page behind the sheet. */
import { createRoot } from 'react-dom/client';
import type { StepUpDemand } from '@ferretry/core-gate/contract';
import { AddDeviceSurface } from '../../../../app/features/settings/add-device-settings.tsx';
import { StepUpDialog } from '../../../../app/features/step-up/step-up-dialog.tsx';
import { stepUpAct } from '../../../../app/lib/grants.ts';
import { StepUpGate } from '../../../../app/lib/step-up-gate.ts';
import { daemonConnection } from '../../../../app/shell-grants.ts';
import { daemonConnection as pairingConnection } from '../../../../app/shell-pairing.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const alone = params.get('alone') === '1';
// a made-up "now": the list says "N minutes ago" from it
const NOW = Date.parse('2026-10-29T21:00:00.000Z');
const CAPABILITIES = ['fleet', 'terminal', 'browser', 'filesystem', 'warden', 'pairing', 'secrets', 'sharing', 'voice', 'device'] as const;
const DAEMON = 'fy_daemon_k7q2m9x4n8v1b6c5z0wd2f8a3e6r9t1y5u7i2o4p6m1';
const PHONE = 'fy_device_id_p4w8n2q6z1x9r5t7m3b0dk';
const LAPTOP = 'fy_device_id_l3j7v9c1h5g2y8s4r6t1uw';
const TABLET = 'fy_device_id_t6b4n8m2x5z1q7p3w9k0de';
const grantsOf = (held: Record<string, { use?: boolean; configure?: boolean }>) =>
  Object.fromEntries(CAPABILITIES.map(capability => [capability, { use: false, configure: false, ...held[capability] }]));
const pairedView = {
  devices: [
    { id: PHONE, name: 'Kai’s phone', platform: 'browser', createdAt: '2026-10-02T09:00:00.000Z', lastSeenAt: '2026-10-29T20:00:00.000Z', idleExpiresAt: '2026-11-29T00:00:00.000Z', grants: grantsOf({ fleet: { use: true, configure: true }, terminal: { use: true }, filesystem: { use: true } }) },
    { id: LAPTOP, name: 'Mika’s laptop', platform: 'browser', createdAt: '2026-10-05T09:00:00.000Z', lastSeenAt: '2026-10-29T11:00:00.000Z', idleExpiresAt: '2026-11-29T00:00:00.000Z', grants: grantsOf({ fleet: { use: true } }) },
    { id: TABLET, name: 'Nova tablet', platform: 'browser', createdAt: '2026-10-10T09:00:00.000Z', lastSeenAt: '2026-10-29T09:00:00.000Z', idleExpiresAt: '2026-11-29T00:00:00.000Z', grants: grantsOf({}) },
  ],
  hostLocal: false,
  thisDeviceId: PHONE,
  mayWiden: grantsOf({ fleet: { use: true, configure: true }, terminal: { use: true } }),
};
const client = {
  request: async (path: string, schema: { parse: (value: unknown) => unknown }) => {
    if (path.split('?')[0] === '/v1/pair/devices') return schema.parse(pairedView);
    throw new Error(`nothing for ${path}`);
  },
};
const connection = pairingConnection({ daemonId: DAEMON, baseUrl: 'https://home-desktop.example', deviceId: PHONE });

// the step-up prompt for one act: adding a device (the act's id is named as the router does when the daemon refuses it)
const machine = daemonConnection({ daemonId: 'fake-daemon', baseUrl: 'http://127.0.0.1:1', deviceId: 'fake-device' });
const describe = (): string => 'The passkey confirmation did not finish. Try again.';
const gate = new StepUpGate({ ceremony: async () => undefined, describe, firstPasskey: async () => false, ownerCommand: async () => undefined });
const act = stepUpAct({ capability: 'pairing', axis: 'use', act: 'add-device' } as StepUpDemand);
void gate.require(machine, act, 'explicit', 'add-device' as never);

const style = document.createElement('style');
style.textContent = 'html,body,#root{height:100%;margin:0}[data-r5-page]{box-sizing:border-box;min-height:100%;padding:0 0 16px}';
document.head.append(style);
const root = document.getElementById('root');
if (root === null) throw new Error('the scene page has no #root');
createRoot(root).render(
  <>
    {alone ? null : (
      <div data-r5-page="">
        <AddDeviceSurface connection={connection} createClient={async () => client as never} now={() => NOW} initialForm="phone" />
      </div>
    )}
    <StepUpDialog gate={gate} machineName={() => 'home-desktop'} />
  </>,
);
