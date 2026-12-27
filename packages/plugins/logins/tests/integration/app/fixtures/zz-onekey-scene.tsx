/** THROWAWAY (never committed): the keys page of a tool over the REAL makers, with made-up everything else. */
import { createRoot } from 'react-dom/client';
import { noteClientDaemon } from '@ferretry/app/testing/settings-shell';
import { AddLoginPanel } from '../../../../app/features/add-login-panel.tsx';
import { REAL_PROVIDER_PRESET_CATALOG } from '../../../../contract/testing/index.ts';
import { login, loginList } from '../../../unit/cli/fakes.ts';
import { scripted } from '../../../unit/app/support/client.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-dark';
const tool = params.get('tool') ?? 'ferretry-free';
const OPEN = { capabilities: [{ capability: 'fleet', use: true, configure: true, configureRefusal: 'granted' }] };
const client = scripted({
  'GET /v1/logins': loginList(login()),
  'GET /v1/grants': OPEN,
  'GET /v1/logins/presets': {
    ...REAL_PROVIDER_PRESET_CATALOG,
    tools: [
      { key: 'ferretry-free', label: 'Ferretry Free', accepts: ['api-key', 'proxy', 'endpoint'] },
      { key: 'kiro', label: 'Kiro', accepts: ['api-key'] },
    ],
  },
  'GET /v1/secrets': { v: 1, health: 'ready', secrets: [], references: [] },
});
noteClientDaemon(client, 'box');
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="kt-chat-surface" style={{ position: 'fixed', inset: 0, overflow: 'auto', padding: 16 }}>
      <div style={{ maxWidth: 560 }}>
        <AddLoginPanel client={client} harness={tool} keysOnly />
      </div>
    </div>,
  );
