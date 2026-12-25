import { createRoot } from 'react-dom/client';
import { RuntimesTab } from '../../../../app/features/fleet/runtimes/runtimes-tab.tsx';
import {
  machine,
  READS,
  runtime,
  scripted,
} from '../../../unit/app/features/fleet/account-support.ts';
import { loginList, loginView } from '../../../unit/app/support/picker.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const variant = params.get('variant') ?? 'three';
history.replaceState({}, '', `/d/box/settings/runtimes/runtimes${location.search}`);

const LONG = 'studio-night-shift-reviewer-login-with-a-very-long-name';
// Made-up files only. work/side/long have a version in effect; fresh/spare have none.
const FILES: Record<string, { files: object[]; issues: object[]; pending: object[] }> = {
  three: {
    files: [
      { path: 'logins/fresh.yaml', state: 'invalid' },
      { path: 'logins/spare.yaml', state: 'pending' },
      { path: 'logins/work.yaml', state: 'invalid' },
      { path: 'logins/side.yaml', state: 'pending' },
    ],
    issues: [
      { path: 'logins/fresh.yaml', line: 2, severity: 'error', message: 'a made-up problem' },
      { path: 'logins/work.yaml', line: 4, severity: 'error', message: 'a made-up problem' },
    ],
    pending: [],
  },
  single: {
    files: [{ path: 'logins/work.yaml', state: 'invalid' }],
    issues: [{ path: 'logins/work.yaml', line: 4, severity: 'error', message: 'a made-up problem' }],
    pending: [],
  },
  long: {
    files: [
      { path: `logins/${LONG}.yaml`, state: 'invalid' },
      { path: 'logins/side.yaml', state: 'pending' },
    ],
    issues: [{ path: `logins/${LONG}.yaml`, line: 12, severity: 'error', message: 'a made-up problem' }],
    pending: [{ path: 'logins/side.yaml', removal: true }],
  },
};

const NAMES = ['work', 'side', LONG];
const runtimes = NAMES.map(name =>
  runtime({
    name: `claude-${name === LONG ? 'night' : name}`,
    harness: 'claude-code',
    credential: { id: name, store: 'host', status: 'ready' },
  }),
);

const shown = machine({ defaultRuntime: runtimes[0]?.name ?? null });
const client = scripted(
  {
    ...READS(),
    'GET /v1/runtimes': { format: 'present', runtimes },
    'GET /v1/logins': loginList(...NAMES.map(name => loginView(name, 'ready', { email: `${name.slice(0, 8)}@studio.example` }))),
    'GET /v1/runtimes/machine': shown,
    'GET /v1/config/status': { directory: '/h/config', ...(FILES[variant] ?? FILES.three) },
  },
  [],
);

const root = document.getElementById('root');
if (root === null) throw new Error('missing #root');
createRoot(root).render(
  <main style={{ margin: '0 auto', maxWidth: 720, padding: '12px 16px' }}>
    <RuntimesTab checking={false} client={client} machine={shown} machineName="studio-mac" onRefresh={() => undefined} onRetry={() => undefined} online />
  </main>,
);
