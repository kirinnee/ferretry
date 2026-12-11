/**
 * THE SLOW-CONNECTION BANNER AND ITS STATUS LINE, as the frame and Settings draw them: the mode is always automatic, so the
 * banner shows only while the detector says slow, says only what was measured, offers no switch, and a dismissal lasts
 * for this visit.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { type Mounted, mount } from '@ferretry/app/testing';
import { BannerQueue, BannerQueueProvider } from '@ferretry/app';
import { SLOW_FOR_MS } from '../../../app/features/link-quality/detector.ts';
import {
  LINK_BANNER_TEXT,
  linkBannerView,
  linkBannerWhy,
  newVisitForTest,
} from '../../../app/features/link-quality/link-banner.tsx';
import { DeviceConnectionPanel } from '../../../app/features/carrier/device-connection-panel.tsx';
import { CarrierPreferenceStore } from '../../../app/lib/carrier-preference.ts';
import { LinkModeStatus } from '../../../app/features/link-quality/link-mode-status.tsx';
import { LinkModeStore } from '../../../app/features/link-quality/link-mode-store.ts';

let view: Mounted | null = null;
beforeEach(() => newVisitForTest());
afterEach(async () => {
  await view?.unmount();
  view = null;
});

/** Banner storage that outlives a page: what a reload finds. */
const memoryBanners = () => {
  const values = new Map<string, string>();
  return () => ({
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  });
};

/**
 * A store over a hand-moved clock: `slow()` feeds 45 s of 1.5 s round trips (30 s of slow median, after the five-sample
 * median has left a fast stretch behind), `fast()` 2.5 min of 50 ms ones.
 */
const newStore = () => {
  const clock = { at: 0 };
  const store = new LinkModeStore({
    now: () => clock.at,
    drops: { snapshot: () => [], subscribe: () => () => undefined },
  });
  const feed = (ms: number, lasting: number) => {
    for (const end = clock.at + lasting; clock.at <= end; clock.at += 5_000) store.rtt(ms);
  };
  return { store, slow: () => feed(1_500, SLOW_FOR_MS + 15_000), fast: () => feed(50, 150_000) };
};

const banner = () => view?.container.querySelector('[data-link-banner]') ?? null;

test('the banner shows only while the link is measured slow, and offers no switch', async () => {
  const { store, slow, fast } = newStore();
  const Banner = linkBannerView(() => ({ mode: store }));
  view = await mount(
    <BannerQueueProvider value={new BannerQueue(memoryBanners())}>
      <Banner navigate={() => undefined} />
    </BannerQueueProvider>,
  );
  expect(banner()).toBeNull();
  await act(async () => slow());
  expect(banner()?.textContent).toContain(LINK_BANNER_TEXT);
  expect(view.container.querySelector('a')).toBeNull();
  expect(banner()?.textContent).not.toContain('Change');
  await act(async () => fast());
  expect(banner()).toBeNull();
});

test('the why line says only what was measured', async () => {
  const { store, slow } = newStore();
  slow();
  const Banner = linkBannerView(() => ({ mode: store }));
  view = await mount(
    <BannerQueueProvider value={new BannerQueue(memoryBanners())}>
      <Banner navigate={() => undefined} />
    </BannerQueueProvider>,
  );
  expect(view.container.querySelector('[data-link-banner-why]')?.textContent).toBe(
    'Shown because replies take about 1.5 s.',
  );
  expect(linkBannerWhy({ kind: 'drops', outages: 2 })).toBe(
    'Shown because the connection dropped 2 times in 5 minutes.',
  );
  expect(linkBannerWhy({ kind: 'browser' })).toBe(
    'Shown because this device says its network is slow, or saving data is on.',
  );
  for (const reason of [{ kind: 'slow', medianMs: 900 }, { kind: 'drops', outages: 3 }, { kind: 'browser' }] as const)
    expect(linkBannerWhy(reason)).not.toMatch(/Always on|you set|you turned/u);
});

test('the X hides it for this visit only: a reload shows it again while the link is still slow', async () => {
  const { store, slow, fast } = newStore();
  const storage = memoryBanners();
  const Banner = linkBannerView(() => ({ mode: store }));
  const tree = (queue: BannerQueue) => (
    <BannerQueueProvider value={queue}>
      <Banner navigate={() => undefined} />
    </BannerQueueProvider>
  );
  slow();
  const queue = new BannerQueue(storage);
  view = await mount(tree(queue));
  expect(banner()).not.toBeNull();
  await act(async () => view?.container.querySelector<HTMLButtonElement>('[data-link-banner-dismiss]')?.click());
  expect(banner()).toBeNull();
  // The same visit draws again: still hidden.
  await view.unmount();
  view = await mount(tree(queue));
  expect(banner()).toBeNull();
  // A reload: a new document over the same browser storage, the link still slow. The banner is back.
  await view.unmount();
  newVisitForTest();
  view = await mount(tree(new BannerQueue(storage)));
  expect(banner()).not.toBeNull();
  // Within a visit, fine and then slow again is a new thing to say.
  await act(async () => view?.container.querySelector<HTMLButtonElement>('[data-link-banner-dismiss]')?.click());
  expect(banner()).toBeNull();
  await act(async () => fast());
  await act(async () => slow());
  expect(banner()).not.toBeNull();
});

test('the banner waits behind a more important banner of the machine, and shows when it is handled', async () => {
  const { store, slow } = newStore();
  slow();
  const queue = new BannerQueue(memoryBanners());
  const release = queue.claim('d1', 'unlock');
  const Banner = linkBannerView(() => ({ mode: store }));
  view = await mount(
    <BannerQueueProvider value={queue}>
      <Banner navigate={() => undefined} />
    </BannerQueueProvider>,
  );
  expect(banner()).toBeNull();
  await act(async () => release());
  expect(banner()).not.toBeNull();
});

test('Settings shows one status line and no choices; it says why when saving data', async () => {
  const { store, slow } = newStore();
  view = await mount(<LinkModeStatus source={store} />);
  const status = () => view?.container.querySelector('[data-link-mode-status]')?.textContent;
  expect(status()).toBe('Not saving data now: this connection looks fine.');
  expect(view.container.querySelectorAll('input')).toHaveLength(0);
  await act(async () => slow());
  expect(status()).toBe('Saving data now, because replies take about 1.5 s.');
});

/** The paired-machine list with nothing paired; the snapshot is one stable object, as a store's is. */
const EMPTY_LIST = { daemons: [] } as never;
const NO_MACHINES = { snapshot: () => EMPTY_LIST, subscribe: () => () => undefined };

test('the Connection panel with no paired machine draws nothing: there is no link to measure', async () => {
  const { store } = newStore();
  view = await mount(
    <DeviceConnectionPanel daemons={NO_MACHINES} preferences={new CarrierPreferenceStore()} linkMode={store} webrtc />,
  );
  expect(view.container.querySelector('[data-device-connection]')).toBeNull();
});

test('the Connection panel with a paired machine draws the status line under the carrier choice', async () => {
  const { store } = newStore();
  const list = {
    daemons: [{ daemon: 'd1', machine: 'Studio', carriers: [] }],
  } as never;
  view = await mount(
    <DeviceConnectionPanel
      daemons={{ snapshot: () => list, subscribe: () => () => undefined }}
      preferences={new CarrierPreferenceStore()}
      linkMode={store}
      webrtc
    />,
  );
  expect(view.container.querySelector('[data-link-mode-status]')?.textContent).toContain('Not saving data now');
  expect(view.container.querySelector('[data-link-mode-option]')).toBeNull();
});
