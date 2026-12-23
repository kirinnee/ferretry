import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { ActiveCarrierCard } from '../../../app/features/carrier/active-carrier-card.tsx';
import { CarrierPreferenceSelector, tunnelSwitchOffer } from '../../../app/features/carrier/carrier-preference-selector.tsx';
import { chooseConnection } from '../../../app/lib/connection.ts';
import type { CarrierSetting } from '../../../app/lib/carrier-preference.ts';
import { TUNNEL_OFF_SENTENCE, TUNNEL_PROGRAM_MISSING } from '../../../contract/index.ts';
import { cloudflaredRemedy } from '../../../daemon/lib/tunnel/connector.ts';
const q = new URLSearchParams(location.search);
document.documentElement.dataset.theme = q.get('theme') ?? 'studio-light';
const s = q.get('s') ?? 'off';
const v = (state: string, sentence: string) => ({ kind: 'known', view: { enabled: state !== 'off', explicit: true, state, tunnelUrl: null, sentence } }) as never;
const states: Record<string, never> = {
  off: v('off', TUNNEL_OFF_SENTENCE), relayonly: v('off', TUNNEL_OFF_SENTENCE),
  coming: v('provisioning', 'Tunnel: on — asking the hosted service for a tunnel'),
  missing: v('unavailable', `Tunnel: on, but unavailable — ${cloudflaredRemedy(TUNNEL_PROGRAM_MISSING)}`),
  other: v('unavailable', 'Tunnel: on, but unavailable — the hosted tunnel service did not answer in 10 s'),
  unused: v('up', 'Tunnel: up'), connecting: v('up', 'Tunnel: up'), moving: v('up', 'Tunnel: up'), arrived: v('up', 'Tunnel: up'), never: v('up', 'Tunnel: up'),
};
const relay = chooseConnection([{ method: { kind: 'relay', relayUrl: 'https://relay.example', operator: 'hosted' }, reachable: true }]);
const tunnel = chooseConnection([{ method: { kind: 'tunnel', tunnelUrl: 'https://k3x9.tunnels.example.com' }, reachable: true }]);
const up = ['unused', 'connecting', 'moving', 'arrived', 'never'].includes(s);
const value: CarrierSetting = s === 'relayonly' || s === 'never' ? 'relay' : s === 'connecting' ? 'auto' : 'default';
createRoot(document.getElementById('root') as HTMLElement).render(
  createElement('main', { className: 'mx-auto flex max-w-[960px] flex-col gap-8 p-panel', 'data-ready': '' },
    createElement(ActiveCarrierCard, { relayAdvertised: true, choice: s === 'connecting' || s === 'moving' ? undefined : s === 'arrived' ? tunnel : relay, connecting: s === 'connecting' || s === 'moving' }),
    createElement(CarrierPreferenceSelector, { legend: 'Connection preference', value, onChange: () => undefined,
      availability: { webrtc: true, tunnelPublished: up, tunnelNote: up ? undefined : 'This machine has no tunnel yet.',
        tunnel: tunnelSwitchOffer(states[s], async () => ({ kind: 'applied' }), async () => undefined, { useNow: s === 'unused' || s === 'coming' ? () => undefined : undefined, arrived: s === 'arrived' ? 'in-use' : s === 'moving' || s === 'never' ? 'on' : undefined }) } })));
