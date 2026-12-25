import { createRoot } from 'react-dom/client';
import { LoginFileNotices } from '../../../../app/features/fleet/runtimes/login-file-notices.tsx';
import type { LiveRuntimesClient } from '../../../../app/lib/client.ts';

const query = new URLSearchParams(location.search);
document.documentElement.dataset.theme = query.get('theme') ?? 'studio-light';
history.replaceState({}, '', `/d/box/settings/runtimes/runtimes${location.search}`);

// Made-up files only: two logins with a version in effect (work, side) and two with none (fresh, spare).
const client = {
  subscribe: () => () => undefined,
  call: async () => ({
    files: [
      { path: 'logins/work.yaml', state: 'invalid' },
      { path: 'logins/side.yaml', state: 'pending' },
      { path: 'logins/fresh.yaml', state: 'invalid' },
      { path: 'logins/spare.yaml', state: 'pending' },
    ],
    issues: [
      { path: 'logins/work.yaml', line: 4, severity: 'error', message: 'a made-up problem' },
      { path: 'logins/fresh.yaml', line: 2, severity: 'error', message: 'a made-up problem' },
    ],
    pending: [],
  }),
} as unknown as LiveRuntimesClient;

createRoot(document.getElementById('root')!).render(
  <div className="mx-auto flex max-w-2xl flex-col gap-4 p-4">
    <h2 className="m-0 text-base">Runtimes</h2>
    <LoginFileNotices client={client} knownLogins={['work', 'side']} />
  </div>,
);
