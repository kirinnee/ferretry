/** One machine's Connection card over a tunnel with a long hostname, at a width and text size the URL sets. Fake data. */
import { createRoot } from 'react-dom/client';
import { ActiveCarrierCard } from '../../../../app/features/carrier/active-carrier-card.tsx';
import { chooseConnection } from '../../../../app/lib/connection.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
document.documentElement.style.fontSize = params.get('text') ?? '';

const choice = chooseConnection([
  { method: { kind: 'tunnel', tunnelUrl: 'https://egvpbmmijxzmrri7.ferretry.stream' }, reachable: true },
]);
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <main style={{ padding: 16 }}>
      <ActiveCarrierCard choice={choice} relayAdvertised machine="Studio" />
    </main>,
  );
