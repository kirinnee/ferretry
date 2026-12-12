/**
 * THE LIVE CONNECTION BLOCK on one fake page: a top bar with the slow-connection indicator (its panel carries the block for the
 * whole device) and one machine's Connection card, opened. A real `ConnectionStatsLog` and `LinkModeStore` over a scripted clock,
 * fed what a session would report: pings (one in twenty unanswered), bytes in and out, and two lost sessions. Fake data
 * throughout; nothing here talks to a machine.
 *
 * `?stats=off` draws the card as it was before the block existed (no source), for the "before" pictures.
 * `?carrier=webrtc` carries the path's own loss figure too.
 */
import { createRoot } from 'react-dom/client';
import { ActiveCarrierCard } from '../../../../app/features/carrier/active-carrier-card.tsx';
import { linkIndicatorView } from '../../../../app/features/link-quality/link-indicator.tsx';
import { LinkModeStore } from '../../../../app/features/link-quality/link-mode-store.ts';
import type { CarrierDrop } from '../../../../app/lib/carrier-drops.ts';
import { chooseConnection, type ConnectionMethod } from '../../../../app/lib/connection.ts';
import { ConnectionStatsLog } from '../../../../app/lib/connection-stats.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const webrtc = params.get('carrier') === 'webrtc';
const statsOn = params.get('stats') !== 'off';

const clock = { at: 10_000_000 };
const drop = (ago: number): CarrierDrop => ({
  at: clock.at - ago,
  daemonId: 'fy_daemon_scene',
  carrier: webrtc ? 'webrtc' : 'relay',
  purpose: 'requests',
  code: 1006,
  reason: 'cut',
  livedMs: 60_000,
  lastHeardMs: 1_000,
  hidden: false,
  online: true,
});

const drops: readonly CarrierDrop[] = [drop(40 * 60_000), drop(12 * 60_000)];
const kind: ConnectionMethod['kind'] = webrtc ? 'webrtc' : 'relay';
const store = new LinkModeStore({
  now: () => clock.at,
  drops: { snapshot: () => [], subscribe: () => () => undefined },
});
const stats = new ConnectionStatsLog({ now: () => clock.at, drops: { snapshot: () => drops } });

// Two minutes of a session: a ping every 5 s, one in twenty unanswered, a round trip around 180 ms (slow enough to turn the mode on).
for (let index = 0; index < 24; index += 1) {
  stats.pinged('fy_daemon_scene', kind);
  if (index % 20 !== 7) {
    const ms = 160 + ((index * 37) % 60);
    clock.at += ms;
    stats.ponged('fy_daemon_scene', kind, ms);
    store.rtt(1_500);
    clock.at += 5_000 - ms;
  } else clock.at += 5_000;
}
// The last ten seconds of traffic.
stats.carried('fy_daemon_scene', kind, 'in', 38_400);
stats.carried('fy_daemon_scene', kind, 'out', 2_100);

const method: ConnectionMethod = webrtc
  ? { kind: 'webrtc' }
  : { kind: 'relay', relayUrl: 'https://relay.example', operator: 'hosted' };
const choice = chooseConnection([{ method, reachable: true }]);
const Indicator = linkIndicatorView(() => ({ mode: store, ...(statsOn ? { stats } : {}) }));

createRoot(document.getElementById('root') as HTMLElement).render(
  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
    <div
      data-slot="top-bar"
      className="flex min-h-[44px] items-center justify-between border-b border-border px-3"
      style={{ background: 'var(--bar-bg)' }}
    >
      <span className="text-ui font-semibold text-fg">Studio</span>
      <span className="inline-flex items-center gap-0.5">
        <Indicator />
      </span>
    </div>
    <main style={{ padding: '0 16px 16px' }}>
      <ActiveCarrierCard
        choice={choice}
        relayAdvertised
        machine="Studio"
        daemon="fy_daemon_scene"
        {...(statsOn ? { stats: { source: stats, ...(webrtc ? { loss: async () => 2 } : {}) } } : {})}
      />
    </main>
  </div>,
);
