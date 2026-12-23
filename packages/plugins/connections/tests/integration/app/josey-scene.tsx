import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { CarrierInUse } from '../../../app/features/carrier/carrier-in-use.tsx';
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
  unused: v('up', 'Tunnel: up'), connecting: v('up', 'Tunnel: up'),
};
const relay = chooseConnection([{ method: { kind: 'relay', relayUrl: 'https://relay.example', operator: 'hosted' }, reachable: true }]);
const value: CarrierSetting = s === 'relayonly' ? 'relay' : s === 'connecting' ? 'auto' : 'default';
createRoot(document.getElementById('root') as HTMLElement).render(
  createElement('main', { className: 'mx-auto flex max-w-[960px] flex-col gap-8 p-panel', 'data-ready': '' },
    createElement(CarrierInUse, { choice: s === 'connecting' ? undefined : relay, connecting: s === 'connecting' }),
    createElement(CarrierPreferenceSelector, { legend: 'Connection preference', value, onChange: () => undefined,
      availability: { webrtc: true, tunnelPublished: s === 'unused' || s === 'connecting', tunnelNote: s === 'unused' || s === 'connecting' ? undefined : 'This machine has no tunnel yet.',
        tunnel: tunnelSwitchOffer(states[s], async () => ({ kind: 'applied' }), async () => undefined, s === 'unused' ? () => undefined : undefined) } })));
