/**
 * The browser entry for THE IMPORT PANEL (W4-2): the real `ImportPanel`, answered by an in-page stand-in for the daemon
 * (synthetic logins only, no real password in the page). `?theme=<palette>-<mode>`; the test opens it, chooses a file and
 * ticks.
 */
import { createRoot } from 'react-dom/client';
import { ImportPanel } from '../../../../app/features/accounts/import-panel.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const PREVIEW = {
  v: 1,
  id: 'ims_000000000000000000000001',
  format: '1password',
  expiresAt: '2026-12-21T04:00:00.000Z',
  rows: [
    {
      row: 0,
      name: 'GitHub (a very long name that has to wrap or clip)',
      host: 'github.com',
      username: 'octo@example.com',
      hasPassword: true,
      hasNote: false,
      hasSeed: true,
    },
    { row: 1, name: 'Plain', host: 'example.com', hasPassword: true, hasNote: true, hasSeed: false },
    {
      row: 2,
      name: 'Old',
      host: 'old.example',
      username: 'me',
      hasPassword: true,
      hasNote: false,
      hasSeed: false,
      duplicateOf: 'OLD',
      duplicateKey: 'L000000000000000000000001',
    },
    { row: 3, name: 'Short', hasPassword: true, hasNote: false, hasSeed: false, problem: 'password_unusable' },
  ],
};

const client = {
  call: async (route: string) => {
    if (route === 'GET /v1/accounts/imports') return { v: 1, imports: [PREVIEW] };
    if (route === 'POST /v1/accounts/imports') return PREVIEW;
    if (route === 'DELETE /v1/accounts/imports/:id') return { id: PREVIEW.id, cancelled: true };
    throw new Error(`the picture asks nothing of ${route}`);
  },
};

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="mx-auto max-w-[640px] p-4" data-scene-ready="">
      <section className="kt-panel p-panel">
        <ImportPanel client={client as never} onSaved={() => undefined} />
      </section>
    </div>,
  );
