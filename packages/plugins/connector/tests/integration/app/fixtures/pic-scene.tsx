import { createRoot } from 'react-dom/client';
import { ConnectorSettings } from '../../../../app/views/connector-settings.tsx';
import { grantView, NOW, OFF, ON, pendingView, scriptedClient } from '../../../unit/app/fixtures.ts';

const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'paint-light';
const off = params.get('view') === 'off';
const status = off ? { ...OFF, disabledReason: undefined } : { ...ON, pending: [pendingView()], grants: [grantView()] };
createRoot(document.getElementById('root') as HTMLElement).render(
  <main className="mx-auto max-w-3xl p-4">
    <ConnectorSettings client={scriptedClient({ 'GET /v1/connector': status })} now={NOW} focus={null} pollMs={600_000} />
  </main>,
);
