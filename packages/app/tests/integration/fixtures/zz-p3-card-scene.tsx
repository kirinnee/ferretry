/**
 * THROWAWAY (website pictures, ROUND 9 PART 3, a SPARE; never merged): THE REAL CONNECTION CARD of the machine's Settings page
 * (`ActiveCarrierCard`, and the page's own preference selector under it), drawn with a MADE-UP MEASURED choice.
 *
 * WHY A SPARE: in the real App over a fake machine nothing is ever carried, so the real page says "Not measured yet" (its own
 * words, and the truth of that scene). This scene hands the real card what the real router would answer after a walk, so the
 * picture shows what the panel says when a way IS connected. Every value is invented: the relay host, the reason, the skips.
 *
 *   ?theme=watercolour-<mode>&way=relay|direct|tunnel|webrtc
 */
import { createRoot } from 'react-dom/client';
import type { ConnectionChoice, ConnectionMethod } from '../../../../plugins/connections/app/lib/connection.ts';
import { ActiveCarrierCard } from '../../../../plugins/connections/app/features/carrier/active-carrier-card.tsx';
import { CarrierPreferenceSelector } from '../../../../plugins/connections/app/features/carrier/carrier-preference-selector.tsx';
import '../../../src/styles/index.css';
import '../../../src/ui/design-system.css';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'watercolour-light';
const way = params.get('way') ?? 'relay';

const DIRECT: ConnectionMethod = { kind: 'direct', daemonUrl: 'https://workshop-host.example' };
const METHODS: Readonly<Record<string, ConnectionMethod>> = {
  relay: { kind: 'relay', relayUrl: 'wss://relay.example/ws', operator: 'hosted' },
  direct: DIRECT,
  tunnel: { kind: 'tunnel', tunnelUrl: 'https://workshop-host-7f3a.example' },
  webrtc: { kind: 'webrtc' },
};
const REASONS: Readonly<Record<string, string>> = {
  relay:
    'The machine’s own address did not answer from this device, and WebRTC did not connect, so the hosted relay is carrying this session.',
  direct: 'This device reaches the machine’s own address, so nothing else carries the session.',
  tunnel: 'The machine’s own address did not answer from this device, so its Cloudflare tunnel is carrying this session.',
  webrtc: 'The machine’s own address did not answer from this device, so a peer-to-peer WebRTC channel is carrying this session.',
};
/** Every carrier the walk tried before the one that carries, in the walk's own order (direct, WebRTC, tunnel, relay). */
const ORDER: readonly ConnectionMethod['kind'][] = ['direct', 'webrtc', 'tunnel', 'relay'];
const DETAIL: Readonly<Record<ConnectionMethod['kind'], string>> = {
  direct: 'the address did not answer',
  webrtc: 'ICE did not connect within 8 s',
  tunnel: 'this machine has no tunnel',
  relay: '',
};
const method = METHODS[way] ?? METHODS.relay ?? { kind: 'webrtc' };
const choice: ConnectionChoice = {
  ok: true,
  method,
  reason: REASONS[way] ?? REASONS.relay ?? '',
  passedOver: ORDER.slice(0, Math.max(0, ORDER.indexOf(method.kind))).map(kind => ({
    method: METHODS[kind] ?? DIRECT,
    detail: DETAIL[kind] ?? '',
    ...(kind === 'tunnel' ? { untried: true as const } : {}),
  })),
};

const availability = { webrtc: true, tunnelPublished: false, tunnelNote: 'This machine has no tunnel yet.' };

function Scene() {
  return (
    <main className="mx-auto flex min-h-0 min-w-0 flex-col gap-8 p-6" data-connection-preference="" style={{ maxWidth: 812 }}>
      <ActiveCarrierCard
        choice={choice}
        relayAdvertised
        health={{ kind: 'connected' }}
        machine="workshop-host"
        daemon="ws"
        preference={{ value: 'default', onChange: () => undefined, availability }}
      />
      <CarrierPreferenceSelector
        legend="Connection preference"
        value="default"
        onChange={() => undefined}
        availability={availability}
      />
    </main>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(<Scene />);
