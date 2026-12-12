/**
 * Add a login's Google Antigravity tile, in a real browser fixture (`?case=idle|awaiting|signed-in|none`). Antigravity's OWN
 * sign-in panel is the REGISTERED one (`registeredPanel`: built by the shell's own registry, over the client), placed in the
 * `settings` slot as its plugin places it. The daemon's `/v1/antigravity/sign-in` answers one fixed state: no real link, code
 * or sign-in. `none` places no panel at all. Only fake values.
 */
import { createRoot } from 'react-dom/client';
import { RouterProvider } from '@ferretry/app/testing/router';
import { registeredPanel, WithSlotPanels } from '@ferretry/app/testing/settings-shell';
import { AddLoginPanel } from '../../../../app/features/add-login-panel.tsx';
import { login, loginList } from '../../../unit/cli/fakes.ts';
import { scripted } from '../../../unit/app/support/client.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const which = params.get('case') ?? 'idle';
const OPEN = { capabilities: [{ capability: 'fleet', use: true, configure: true, configureRefusal: 'granted' }] };
const EXPIRES = '2026-12-11T06:10:00.000Z';

const STATES: Readonly<Record<string, unknown>> = {
  idle: { state: 'idle' },
  awaiting: {
    state: 'awaiting-code',
    expiresAt: EXPIRES,
    verificationUrl: 'https://accounts.google.com/o/oauth2/auth?client_id=fake&state=fake',
  },
  'signed-in': { state: 'signed-in' },
};
const fixed = STATES[which] ?? STATES['idle'];

const client = scripted({
  'GET /v1/logins/presets': {
    presets: [],
    tools: [
      { key: 'claude-code', label: 'Claude Code' },
      { key: 'codex', label: 'Codex' },
      { key: 'antigravity', label: 'Google Antigravity', machine: true },
    ],
  },
  'GET /v1/logins': loginList(login()),
  'GET /v1/grants': OPEN,
  'GET /v1/antigravity/sign-in': fixed,
  'POST /v1/antigravity/sign-in': fixed,
  'POST /v1/antigravity/sign-in/code': fixed,
  'DELETE /v1/antigravity/sign-in': STATES['idle'],
});
window.history.replaceState({}, '', '/d/box/settings/logins');

const panels = which === 'none' ? [] : [registeredPanel('antigravity', 'sign-in', client)];

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="kt-chat-surface" style={{ position: 'fixed', inset: 0, overflow: 'auto', padding: 16 }}>
      <div style={{ maxWidth: 1_100 }}>
        <WithSlotPanels slots={{ settings: panels }}>
          <RouterProvider>
            <AddLoginPanel client={client} />
          </RouterProvider>
        </WithSlotPanels>
      </div>
    </div>,
  );
