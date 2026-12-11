/**
 * THE SLOW-CONNECTION INDICATOR AND ITS STATUS LINE on one fake page: a top bar shaped like the phone's title bar, with the
 * indicator where the shell draws the plugins' indicators (beside the theme button), and Settings › This device › Connection
 * (the status line) under it. A real `LinkModeStore` over a scripted clock: the test feeds round trips
 * (`window.__feed(ms)`) and the mode turns on by itself, exactly as it does for a person. Fake data throughout; nothing here
 * talks to a machine.
 */
import { createRoot } from 'react-dom/client';
import type { CarrierDrop } from '../../../../app/lib/carrier-drops.ts';
import { linkIndicatorView } from '../../../../app/features/link-quality/link-indicator.tsx';
import { LinkModeStore } from '../../../../app/features/link-quality/link-mode-store.ts';
import { LinkModeStatus } from '../../../../app/features/link-quality/link-mode-status.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-dark';

const clock = { at: 0 };
// A drop log the test adds to (`window.__drop(seconds)`): `seconds` pass, then one counted drop (a cut session) is logged.
let drops: readonly CarrierDrop[] = [];
const dropListeners = new Set<() => void>();
const store = new LinkModeStore({
  now: () => clock.at,
  drops: {
    snapshot: () => drops,
    subscribe: listener => {
      dropListeners.add(listener);
      return () => void dropListeners.delete(listener);
    },
  },
});
const w = window as unknown as {
  __store: LinkModeStore;
  __feed: (rttMs: number) => void;
  __drop: (afterSeconds: number) => void;
  __navigated: string[];
};
w.__store = store;
w.__navigated = [];
/** One answered ping: five seconds pass, then a round trip of `rttMs` is heard. */
w.__feed = rttMs => {
  clock.at += 5_000;
  store.rtt(rttMs);
};

w.__drop = afterSeconds => {
  clock.at += afterSeconds * 1_000;
  drops = [
    ...drops,
    {
      at: clock.at,
      daemonId: 'fy_daemon_scene',
      carrier: 'relay',
      purpose: 'requests',
      code: 1006,
      reason: 'cut',
      livedMs: 60_000,
      lastHeardMs: 1_000,
      hidden: false,
      online: true,
    },
  ];
  for (const listener of [...dropListeners]) listener();
};

const Indicator = linkIndicatorView(() => ({ mode: store }));

createRoot(document.getElementById('root') as HTMLElement).render(
  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
    <div
      data-slot="top-bar"
      className="flex min-h-[44px] items-center justify-between border-b border-border px-3"
      style={{ background: 'var(--bar-bg)' }}
    >
      <span className="text-ui font-semibold text-fg">Settings</span>
      <span className="inline-flex items-center gap-0.5">
        <Indicator />
      </span>
    </div>
    <main style={{ padding: '0 16px 16px' }}>
      <h3 className="m-0 mb-2 text-row font-semibold text-fg">Connection</h3>
      <LinkModeStatus source={store} />
    </main>
  </div>,
);
