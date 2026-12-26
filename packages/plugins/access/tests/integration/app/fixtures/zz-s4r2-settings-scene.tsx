/** THROWAWAY (website pictures, ROUND 2): the REAL AddDeviceSurface and SecurityLogSurface over a fake client with made-up data. */
import { createRoot } from 'react-dom/client';
import { AddDeviceSurface } from '../../../../app/features/settings/add-device-settings.tsx';
import { SecurityLogSurface } from '../../../../app/features/settings/security-log-settings.tsx';
import { daemonConnection } from '../../../../app/shell-pairing.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
// A made-up "now": the lists say "12 minutes ago" from it; no real date is on screen.
const NOW = Date.parse('2026-10-29T21:00:00.000Z');
/** The gate's ten capabilities, spelled here because the app package never imports a plugin. */
const CAPABILITIES = ['fleet', 'terminal', 'browser', 'filesystem', 'warden', 'pairing', 'secrets', 'sharing', 'voice', 'device'] as const;
const DAEMON = 'fy_daemon_k7q2m9x4n8v1b6c5z0wd2f8a3e6r9t1y5u7i2o4p6m1';
const PHONE = 'fy_device_id_p4w8n2q6z1x9r5t7m3b0dk';
const LAPTOP = 'fy_device_id_l3j7v9c1h5g2y8s4r6t1uw';
const TABLET = 'fy_device_id_t6b4n8m2x5z1q7p3w9k0de';
const grantsOf = (held: Record<string, { use?: boolean; configure?: boolean }>) =>
  Object.fromEntries(CAPABILITIES.map(capability => [capability, { use: false, configure: false, ...held[capability] }]));

const pairedView = {
  devices: [
    {
      id: PHONE,
      name: 'Kai’s phone',
      platform: 'browser',
      createdAt: '2026-10-02T09:00:00.000Z',
      lastSeenAt: '2026-10-29T20:00:00.000Z',
      idleExpiresAt: '2026-11-29T00:00:00.000Z',
      grants: grantsOf({ fleet: { use: true, configure: true }, terminal: { use: true }, filesystem: { use: true } }),
    },
    {
      id: LAPTOP,
      name: 'Mika’s laptop',
      platform: 'browser',
      createdAt: '2026-10-05T09:00:00.000Z',
      lastSeenAt: '2026-10-29T11:00:00.000Z',
      idleExpiresAt: '2026-11-29T00:00:00.000Z',
      grants: grantsOf({ fleet: { use: true } }),
    },
    {
      id: TABLET,
      name: 'Nova tablet',
      platform: 'browser',
      createdAt: '2026-10-10T09:00:00.000Z',
      lastSeenAt: '2026-10-29T09:00:00.000Z',
      idleExpiresAt: '2026-11-29T00:00:00.000Z',
      grants: grantsOf({}),
    },
  ],
  hostLocal: false,
  thisDeviceId: PHONE,
  mayWiden: grantsOf({ fleet: { use: true, configure: true }, terminal: { use: true } }),
};

/** A fixed FAKE code (docs/pairing.md: every screenshot of a code uses one) and a made-up link: the QR is the real panel's own drawing of it. */
const minted = {
  pairingId: 'fy_pair_q2m9x4n8v1b6c5z0wd2f8a',
  code: '2345-6789',
  ttlSeconds: 120,
  daemonId: DAEMON,
  daemonName: 'home-desktop',
  grants: 'full',
  form: 'phone',
  daemonUrl: 'https://home-desktop.example',
  pairUrl: `https://ferretry.example/pair#v1;url=https%3A%2F%2Fhome-desktop.example;code=2345-6789;fp=${DAEMON}`,
  reach: 'any-device',
};

const record = (minutesAgo: number, event: string, actor: unknown, outcome = 'succeeded', detail: object = {}) => ({
  at: new Date(NOW - minutesAgo * 60_000).toISOString(),
  event,
  actor,
  outcome,
  ...detail,
});
const audit = {
  kept: [
    record(12, 'device.paired', { kind: 'host' }, 'succeeded', { subject: 'Nova tablet' }),
    record(190, 'device.revoked', { kind: 'device', deviceId: PHONE, deviceName: 'Kai’s phone' }, 'succeeded', { subject: 'Old laptop' }),
  ],
  keptTotal: 2,
  records: [
    record(25, 'secrets.used', { kind: 'host' }, 'succeeded', { subject: 'STRIPE_KEY' }),
    record(185, 'terminal.opened', { kind: 'device', deviceId: PHONE, deviceName: 'Kai’s phone' }),
    record(305, 'pairing.refused', { kind: 'anonymous' }, 'refused'),
  ],
  unreadable: 0,
};

const client = {
  request: async (path: string, schema: { parse: (value: unknown) => unknown }) => {
    const p = path.split('?')[0];
    if (p === '/v1/pair/devices') return schema.parse(pairedView);
    // 1:42 left of the code's two minutes
    if (p === '/v1/pair/code') return schema.parse({ ...minted, expiresAt: new Date(NOW + 102_000).toISOString() });
    if (p === '/v1/audit') return schema.parse(audit);
    throw new Error(`nothing for ${String(p)}`);
  },
};
const connection = daemonConnection({ daemonId: DAEMON, baseUrl: 'https://home-desktop.example', deviceId: PHONE });
const root = document.getElementById('root');
if (root === null) throw new Error('no #root');
const piece = params.get('piece');
createRoot(root).render(
  // `wide`: no margin of the scene's own, so the panel is the whole 390 of the phone layout
  <div style={{ padding: params.get('wide') === '1' ? 0 : '8px 12px' }}>
    {piece === 'audit' ? (
      <SecurityLogSurface connection={connection} createClient={async () => client as never} now={() => NOW} />
    ) : (
      <AddDeviceSurface connection={connection} createClient={async () => client as never} now={() => NOW} initialForm="phone" />
    )}
  </div>,
);
