/** THROWAWAY (website pictures, ROUND 5): segment 3. The REAL Connection card of one machine (the connections plugin), relay carrier,
 * its details opened by a tap, over made-up figures. */
import { swatchAttributes } from '@ferretry/app';
import { createRoot } from 'react-dom/client';
import { ActiveCarrierCard } from '../../../../../connections/app/features/carrier/active-carrier-card.tsx';
import { chooseConnection } from '../../../../../connections/app/lib/connection.ts';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') ?? 'studio-light';
const setLook = (name: string): void => {
  const root = document.documentElement;
  const { 'data-style': style, 'data-palette': palette, 'data-mode': mode } = swatchAttributes(name);
  root.setAttribute('data-style', style);
  root.setAttribute('data-palette', palette);
  root.setAttribute('data-mode', mode);
  root.setAttribute('data-theme', name);
};
setLook(theme);
const W = 390;
const RELAY = { kind: 'relay', relayUrl: 'wss://relay.example', operator: 'hosted' } as const;
const statsOf = () =>
  ({
    carrier: 'relay',
    pingMs: 64,
    medianMs: 71,
    relayLegIncluded: true,
    missedPercent: 0,
    drops: 0,
    inBytesPerSecond: 14_200,
    outBytesPerSecond: 900,
  }) as never;
const choice = chooseConnection([{ method: RELAY, reachable: true }]);
const root = document.getElementById('root');
if (root === null) throw new Error('no #root');
createRoot(root).render(
  // 12 px of air above the card and at its sides, inside the picture (the test ends the picture under the card's last shown line)
  <div data-piece style={{ boxSizing: 'border-box', width: W, padding: '12px 12px 0', background: 'var(--bg)' }}>
    <ActiveCarrierCard
      choice={choice}
      relayAdvertised
      health={{ kind: 'connected' }}
      machine="Home-desktop"
      daemon="d-home"
      preference={{ value: 'relay', onChange: () => undefined, availability: { webrtc: true, tunnelPublished: false } }}
      stats={{ source: { read: statsOf() } }}
    />
  </div>,
);
