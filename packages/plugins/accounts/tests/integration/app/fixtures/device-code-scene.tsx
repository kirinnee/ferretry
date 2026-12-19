/**
 * The browser entry for THE DEVICE-CODE CARD (W3-2): the real `DeviceCodeCard` on a request in each state (synthetic account only).
 *
 *   ?theme=<palette>-<mode>&state=service|host|unproved|several|finished
 */
import { createRoot } from 'react-dom/client';
import { DeviceCodeCard } from '../../../../app/features/sign-in-approval/device-code-card.tsx';
import { DeviceCodeSchema } from '../../../../contract/routes/index.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const state = params.get('state') ?? 'service';

const base = {
  id: `dc_${'0'.repeat(23)}1`,
  ferret: 'mvwxxxhv-11b529cb',
  agentName: 'marlow',
  terminal: 'dev',
  program: 'aws',
  service: 'aws',
  account: { id: 'PROD', label: 'Prod AWS' },
  code: 'QBTH-MWKR',
  host: 'device.sso.us-east-1.amazonaws.com',
  path: '/',
  amber: 'program',
  raisedAt: '2026-12-19T09:00:00.000Z',
  expiresAt: '2099-12-19T09:10:00.000Z',
  state: 'waiting',
};
const variants: Record<string, Record<string, unknown>> = {
  service: {},
  host: { service: 'other', host: 'github.com.login-device.example', path: '/login/device', amber: 'host' },
  unproved: { program: 'node' },
  several: { amber: 'several' },
  finished: { state: 'finished' },
};

const request = DeviceCodeSchema.parse({ ...base, ...variants[state] });
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="mx-auto max-w-[640px] p-4" data-scene-ready="">
      <section className="kt-panel p-panel">
        <DeviceCodeCard request={request} onDismiss={async () => undefined} />
      </section>
    </div>,
  );
