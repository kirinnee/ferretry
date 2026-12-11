/**
 * THE SLOW-CONNECTION BANNER AND ITS STATUS LINE on one fake page: the strip where device views draw (the banner), and
 * Settings › This device › Connection (the status line) under it. A real `LinkModeStore` over a scripted clock: the test feeds round trips
 * (`window.__feed(ms)`) and the mode turns on by itself, exactly as it does for a person. Fake data throughout; nothing here
 * talks to a machine.
 */
import { createRoot } from 'react-dom/client';
import { linkBannerView } from '../../../../app/features/link-quality/link-banner.tsx';
import { LinkModeStore } from '../../../../app/features/link-quality/link-mode-store.ts';
import { LinkModeStatus } from '../../../../app/features/link-quality/link-mode-status.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-dark';

const clock = { at: 0 };
const store = new LinkModeStore({
  now: () => clock.at,
  drops: { snapshot: () => [], subscribe: () => () => undefined },
});
const w = window as unknown as {
  __store: LinkModeStore;
  __feed: (rttMs: number) => void;
  __navigated: string[];
};
w.__store = store;
w.__navigated = [];
/** One answered ping: five seconds pass, then a round trip of `rttMs` is heard. */
w.__feed = rttMs => {
  clock.at += 5_000;
  store.rtt(rttMs);
};

const Banner = linkBannerView(() => ({ mode: store }));

createRoot(document.getElementById('root') as HTMLElement).render(
  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
    <div data-slot="status">
      <Banner navigate={to => void w.__navigated.push(to)} />
    </div>
    <main style={{ padding: '0 16px 16px' }}>
      <h3 className="m-0 mb-2 text-row font-semibold text-fg">Connection</h3>
      <LinkModeStatus source={store} />
    </main>
  </div>,
);
