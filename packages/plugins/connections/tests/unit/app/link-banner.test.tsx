/**
 * THE SLOW-CONNECTION BANNER AND ITS SWITCH, as the frame draws them: the banner shows only in saver mode, says the one
 * line, and links to the switch; the switch writes the device's setting.
 */
import { afterEach, expect, test } from 'bun:test';
import { DEVICE_SETTINGS_HREF } from '@ferretry/app';
import { act } from 'react';
import { type Mounted, mount } from '@ferretry/app/testing';
import { BannerQueue, BannerQueueProvider } from '@ferretry/app';
import {
  LINK_BANNER_TEXT,
  LINK_BANNER_WHY_AUTO,
  LINK_BANNER_WHY_ON,
  linkBannerView,
} from '../../../app/features/link-quality/link-banner.tsx';
import { DeviceConnectionPanel } from '../../../app/features/carrier/device-connection-panel.tsx';
import { CarrierPreferenceStore } from '../../../app/lib/carrier-preference.ts';
import { LinkModeToggle } from '../../../app/features/link-quality/link-mode-toggle.tsx';
import { LinkModeStore } from '../../../app/features/link-quality/link-mode-store.ts';
import { askToRevealSlowConnection } from '../../../app/features/link-quality/reveal.ts';
import { memoryStore } from '@ferretry/app';

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const memoryBanners = () => {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
};

const newStore = () =>
  new LinkModeStore({
    now: () => 0,
    drops: { snapshot: () => [], subscribe: () => () => undefined },
    storage: memoryStore(),
  });

test('the banner shows only in saver mode, and Change goes to the device settings route', async () => {
  const store = newStore();
  const gone: string[] = [];
  const queue = new BannerQueue(memoryBanners);
  const Banner = linkBannerView(() => ({ mode: store }));
  view = await mount(
    <BannerQueueProvider value={queue}>
      <Banner navigate={to => void gone.push(to)} />
    </BannerQueueProvider>,
  );
  expect(view.container.querySelector('[data-link-banner]')).toBeNull();

  await act(async () => store.setSetting('on'));
  const banner = view.container.querySelector('[data-link-banner]');
  expect(banner?.textContent).toContain(LINK_BANNER_TEXT);
  const link = view.container.querySelector<HTMLAnchorElement>('[data-link-banner-link]');
  expect(link?.getAttribute('href')).toBe(DEVICE_SETTINGS_HREF);
  await act(async () => link?.click());
  expect(gone).toEqual(['/settings']);

  await act(async () => store.setSetting('off'));
  expect(view.container.querySelector('[data-link-banner]')).toBeNull();
});

// `/settings` is the one route that works whatever the machines are: it opens the selected machine's section when that
// machine is usable and is itself the recovery page when it is not (`DeviceSettingsPage`). A link to the SELECTED machine's
// section looped back to its stop page when that machine was unreachable, and vanished with no machine paired. The stopped
// machine case is the shell's: `whole-daemon-connection-link.test.tsx` proves `/settings` stays the recovery page there.
test('Change is offered and goes to /settings with no paired machine', async () => {
  const store = newStore();
  store.setSetting('on');
  const gone: string[] = [];
  const queue = new BannerQueue(memoryBanners);
  const Banner = linkBannerView(() => ({ mode: store }));
  view = await mount(
    <BannerQueueProvider value={queue}>
      <Banner navigate={to => void gone.push(to)} />
    </BannerQueueProvider>,
  );
  const link = view.container.querySelector<HTMLAnchorElement>('[data-link-banner-link]');
  expect(link?.getAttribute('href')).toBe('/settings');
  await act(async () => link?.click());
  expect(gone).toEqual(['/settings']);
});

test('the switch draws Auto, Always on and Off, and choosing one changes the mode', async () => {
  const store = newStore();
  view = await mount(<LinkModeToggle source={store} />);
  const labels = [...view.container.querySelectorAll('[data-link-mode-option]')].map(node => node.textContent);
  expect(labels.map(text => text?.split('Saves')[0]?.split('Always saves')[0]?.split('Never')[0])).toEqual([
    'Auto',
    'Always on',
    'Off',
  ]);
  expect(view.container.querySelector('[data-link-mode-status]')?.textContent).toContain('Not saving data now');
  const on = view.container.querySelector<HTMLInputElement>('[data-link-mode-option="on"] input');
  await act(async () => on?.click());
  expect(store.setting()).toBe('on');
  expect(store.linkMode()).toBe('saver');
  expect(view.container.querySelector('[data-link-mode-status]')?.textContent).toContain('you turned it on');
});

/** The paired-machine list with nothing paired; the snapshot is one stable object, as a store's is. */
const EMPTY_LIST = { daemons: [] } as never;
const NO_MACHINES = { snapshot: () => EMPTY_LIST, subscribe: () => () => undefined };

// The banner's Change lands on /settings, which draws this panel. With the last machine unpaired the panel used to draw
// nothing, so a device left on Always on had no switch to turn it off.
test('the real Connection panel with no paired machine still draws the switch, and it switches the mode', async () => {
  const store = newStore();
  store.setSetting('on');
  view = await mount(
    <DeviceConnectionPanel daemons={NO_MACHINES} preferences={new CarrierPreferenceStore()} linkMode={store} webrtc />,
  );
  expect(view.container.querySelector('[data-device-connection]')).not.toBeNull();
  expect(view.container.querySelector('[data-link-mode-toggle="on"]')).not.toBeNull();
  // Nothing machine-specific is drawn.
  expect(view.container.querySelectorAll('fieldset')).toHaveLength(1);
  const off = view.container.querySelector<HTMLInputElement>('[data-link-mode-option="off"] input');
  await act(async () => off?.click());
  expect(store.setting()).toBe('off');
  expect(view.container.querySelector('[data-link-mode-toggle="off"]')).not.toBeNull();
});

test('the Connection panel with no machine and no switch to show draws nothing', async () => {
  view = await mount(<DeviceConnectionPanel daemons={NO_MACHINES} preferences={new CarrierPreferenceStore()} webrtc />);
  expect(view.container.querySelector('[data-device-connection]')).toBeNull();
});

test("the banner says WHEN it is shown, in the detector's own numbers, or that the person turned it on", async () => {
  const store = newStore();
  const queue = new BannerQueue(memoryBanners);
  const Banner = linkBannerView(() => ({ mode: store }));
  store.setSetting('on');
  view = await mount(
    <BannerQueueProvider value={queue}>
      <Banner navigate={() => undefined} />
    </BannerQueueProvider>,
  );
  const why = () => view?.container.querySelector('[data-link-banner-why]')?.textContent;
  expect(why()).toBe(LINK_BANNER_WHY_ON);
  expect(LINK_BANNER_WHY_AUTO).toContain('0.6 s');
  // Auto with the detector alone: the switch says Auto, so the line names the measurement.
  const auto = new LinkModeStore({
    now: () => 0,
    drops: {
      snapshot: () =>
        [
          { at: 0, hidden: false },
          { at: 0, hidden: false },
        ] as never,
      subscribe: () => () => undefined,
    },
    storage: memoryStore(),
  });
  expect(auto.linkMode()).toBe('saver');
  await view.unmount();
  const AutoBanner = linkBannerView(() => ({ mode: auto }));
  view = await mount(
    <BannerQueueProvider value={new BannerQueue(memoryBanners)}>
      <AutoBanner navigate={() => undefined} />
    </BannerQueueProvider>,
  );
  expect(why()).toBe(LINK_BANNER_WHY_AUTO);
});

test('the X hides the banner on this device; it stays hidden while slow, and comes back after the link was fine', async () => {
  const store = newStore();
  const queue = new BannerQueue(memoryBanners);
  const Banner = linkBannerView(() => ({ mode: store }));
  const tree = (
    <BannerQueueProvider value={queue}>
      <Banner navigate={() => undefined} />
    </BannerQueueProvider>
  );
  store.setSetting('on');
  view = await mount(tree);
  expect(view.container.querySelector('[data-link-banner]')).not.toBeNull();
  await act(async () => view?.container.querySelector<HTMLButtonElement>('[data-link-banner-dismiss]')?.click());
  expect(view.container.querySelector('[data-link-banner]')).toBeNull();
  // Slow all the while: still hidden, however the page draws again.
  await act(async () => view?.unmount());
  view = await mount(tree);
  expect(view.container.querySelector('[data-link-banner]')).toBeNull();
  // The link is fine (Off), and then slow again: it is a new thing to say.
  await act(async () => store.setSetting('off'));
  await act(async () => store.setSetting('on'));
  expect(view.container.querySelector('[data-link-banner]')).not.toBeNull();
});

test('the banner waits behind a more important banner of the machine, and shows when it is handled', async () => {
  const store = newStore();
  store.setSetting('on');
  const queue = new BannerQueue(memoryBanners);
  const release = queue.claim('d1', 'unlock');
  const Banner = linkBannerView(() => ({ mode: store }));
  view = await mount(
    <BannerQueueProvider value={queue}>
      <Banner navigate={() => undefined} />
    </BannerQueueProvider>,
  );
  expect(view.container.querySelector('[data-link-banner]')).toBeNull();
  await act(async () => release());
  expect(view.container.querySelector('[data-link-banner]')).not.toBeNull();
});

test('Change asks the Slow connection switch to bring itself into view and take focus', async () => {
  const store = newStore();
  store.setSetting('on');
  view = await mount(<LinkModeToggle source={store} />);
  const field = view.container.querySelector<HTMLElement>('[data-link-mode-toggle]');
  let scrolled = 0;
  if (field !== null)
    field.scrollIntoView = () => {
      scrolled += 1;
    };
  await act(async () => askToRevealSlowConnection());
  expect(scrolled).toBe(1);
  expect(document.activeElement).toBe(view.container.querySelector('[data-link-mode-option="on"] input'));
});

test('an ask made before the switch is drawn is taken when it draws, once', async () => {
  askToRevealSlowConnection();
  const store = newStore();
  view = await mount(<LinkModeToggle source={store} />);
  expect(document.activeElement).toBe(view.container.querySelector('[data-link-mode-option="auto"] input'));
  (document.activeElement as HTMLElement | null)?.blur();
  await view.unmount();
  view = await mount(<LinkModeToggle source={store} />);
  expect(document.activeElement).not.toBe(view.container.querySelector('[data-link-mode-option="auto"] input'));
});
