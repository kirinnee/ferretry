import { createRoot } from 'react-dom/client';
import { EveningSignInsView } from '../../../../app/views/evening-sign-ins.tsx';
import { McpSignInsSettings } from '../../../../app/views/sign-ins-settings.tsx';

const query = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = query.get('theme') ?? 'studio-light';
const names = ['aws · work', 'grafana-repo-infrastructure-with-a-long-workspace-name', 'personal-tools'];
const rows = names.map(name => ({ id: name, name, expiresAt: '2026-12-18T10:10:00.000Z', ends: '2:10 AM' }));
const context = JSON.stringify({ day: '2026-12-17', timeZone: 'America/Los_Angeles', rows, sent: true });
const client = {
  call: async (route: string) => {
    if (route === 'GET /v1/grants')
      return { capabilities: [{ capability: 'fleet', configure: true, configureRefusal: 'granted' }] };
    if (route === 'GET /v1/mcp/auth')
      return {
        connections: rows.map(row => ({
          component: row.id,
          state: 'signed-in',
          renewable: false,
          expiresAt: row.expiresAt,
          origin: { kind: 'global' },
          secrets: [],
        })),
      };
    throw new Error(`No fixture for ${route}`);
  },
  subscribe: () => () => undefined,
} as never;

createRoot(document.getElementById('root')!).render(
  <main className="mx-auto flex min-w-0 max-w-[48rem] flex-col gap-md p-panel">
    {window.location.pathname.includes('/settings/') ? (
      <McpSignInsSettings client={client} now={() => Date.parse('2026-12-18T05:00:00Z')} />
    ) : (
      <>
        <h1 className="m-0 text-title text-fg">Sign in before bed</h1>
        <p className="m-0 text-cell text-muted">These sign-ins expire before 9 AM and cannot renew by themselves.</p>
        <EveningSignInsView value={{ daemon: 'test-machine', context }} />
      </>
    )}
  </main>,
);
