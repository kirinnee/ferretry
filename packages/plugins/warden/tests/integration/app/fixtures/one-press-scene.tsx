/** Throwaway look at the one-press page: the REAL Warden settings surface over a scripted client and invented names. */
import { createRoot } from 'react-dom/client';
import { WardenConfigSurface } from '../../../../app/features/warden/warden-config-card.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { fakeWardenClient } from '../../../support/app/clients.ts';
import { wardenConfig } from '../../../support/app/warden.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const config = wardenConfig({ layers: { jev: false, llm: false } });
const client = fakeWardenClient({ config: async () => ({ config, accounts: [], warnings: [] }) });
const logins = [
  { id: 'alpha', label: 'Work login', on: false },
  { id: 'beta', label: 'Home login', on: true },
];
const root = document.getElementById('root') ?? document.body.appendChild(document.createElement('div'));
createRoot(root).render(
  <div style={{ maxWidth: 980, margin: '0 auto', padding: 16 }}>
    <WardenConfigSurface
      connection={daemonConnection({ daemonId: 'demo' })}
      createClient={async () => client}
      deps={{
        speedups: async () => ({ vault: 'ok', providers: [] }),
        catalog: async () => ({ accounts: [] }),
        pending: async () => false,
        useConfigChange: () => undefined,
        marks: async () => logins,
      }}
    />
  </div>,
);
