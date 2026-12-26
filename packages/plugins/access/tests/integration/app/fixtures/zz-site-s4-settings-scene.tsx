/** THROWAWAY (website pictures): the REAL AddDeviceSurface and SecurityLogSurface over a fake client with made-up data. */
import { createRoot } from 'react-dom/client';
import { AddDeviceSurface } from '../../../../app/features/settings/add-device-settings.tsx';
import { SecurityLogSurface } from '../../../../app/features/settings/security-log-settings.tsx';
import { daemonConnection } from '../../../../app/shell-pairing.ts';
import { audit, DAEMON, minted, pairedView, THIS_DEVICE } from './zz-site-s4-data.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const NOW = Date.parse('2026-11-19T21:00:00.000Z');
const client = {
  request: async (path: string, schema: { parse: (value: unknown) => unknown }) => {
    const p = path.split('?')[0];
    if (p === '/v1/pair/devices') return schema.parse(pairedView);
    if (p === '/v1/pair/code') return schema.parse({ ...minted, expiresAt: new Date(NOW + 119_000).toISOString() });
    if (p === '/v1/audit') return schema.parse(audit);
    throw new Error(`nothing for ${String(p)}`);
  },
};
const connection = daemonConnection({ daemonId: DAEMON, baseUrl: 'https://nova-desktop.example.test', deviceId: THIS_DEVICE });
const root = document.getElementById('root');
if (root === null) throw new Error('no #root');
const piece = params.get('piece');
createRoot(root).render(
  <div style={{ padding: '8px 12px' }}>
    {piece === 'audit' ? (
      <SecurityLogSurface connection={connection} createClient={async () => client as never} now={() => NOW} />
    ) : (
      <AddDeviceSurface connection={connection} createClient={async () => client as never} now={() => NOW} initialForm="phone" />
    )}
  </div>,
);
