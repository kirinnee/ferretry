import { createRoot } from 'react-dom/client';
import { ConfigFilesSurface } from '../../../../../../core/kernel/app/config-files/panel.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const variant = params.get('variant') ?? 'fresh';
const file = { fresh: 'logins/fresh.yaml', side: 'logins/side.yaml', removal: 'logins/side.yaml' }[variant] ?? 'logins/fresh.yaml';
history.replaceState({}, '', `/d/box/settings/kernel/files?file=${encodeURIComponent(file)}`);

const FILES = [
  { path: 'host.yaml', kind: 'host', state: 'ok' },
  { path: 'logins/fresh.yaml', kind: 'logins', state: 'invalid' },
  { path: 'logins/side.yaml', kind: 'logins', state: variant === 'fresh' ? 'ok' : 'pending' },
  { path: 'logins/work.yaml', kind: 'logins', state: 'ok' },
  { path: 'warden.yaml', kind: 'warden', state: 'ok' },
];
const PENDING =
  variant === 'fresh'
    ? []
    : [
        variant === 'removal'
          ? { path: 'logins/side.yaml', etag: 'e2', removal: true, changes: ['takes away the login side'], madeByLine: 'Made by the ferret studio-a1.' }
          : { path: 'logins/side.yaml', etag: 'e2', changes: ['raises the variable limit of the login side'], madeByLine: 'Made by the ferret studio-a1.' },
      ];
const ISSUES = [{ path: 'logins/fresh.yaml', line: 3, severity: 'error', message: 'a made-up problem' }];

const client = {
  subscribe: () => () => undefined,
  call: async (route: string, init?: { query?: Record<string, string> }) => {
    if (route === 'GET /v1/config/status') return { directory: '/h/config', files: FILES, issues: ISSUES, pending: PENDING };
    if (route === 'GET /v1/config/file')
      return {
        path: init?.query?.path ?? file,
        exists: true,
        text: 'name: fresh\nvariables:\n  KEY: [oops\n',
        etag: 'e1',
        issues: ISSUES,
      };
    return {};
  },
};

const root = document.getElementById('root');
if (root === null) throw new Error('missing #root');
createRoot(root).render(
  <main style={{ margin: '0 auto', maxWidth: 720, padding: '12px 0' }}>
    <ConfigFilesSurface client={client as never} />
  </main>,
);
