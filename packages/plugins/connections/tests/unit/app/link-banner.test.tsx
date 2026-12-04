/**
 * THE SLOW-CONNECTION BANNER AND ITS SWITCH, as the frame draws them: the banner shows only in saver mode, says the one
 * line, and links to the switch; the switch writes the device's setting.
 */
import { afterEach, expect, test } from 'bun:test';
import { DEVICE_SETTINGS_HREF } from '@ferretry/app';
import { act } from 'react';
import { type Mounted, mount } from '@ferretry/app/testing';
import { LINK_BANNER_TEXT, linkBannerView } from '../../../app/features/link-quality/link-banner.tsx';
import { DeviceConnectionPanel } from '../../../app/features/carrier/device-connection-panel.tsx';
import { CarrierPreferenceStore } from '../../../app/lib/carrier-preference.ts';
import { LinkModeToggle } from '../../../app/features/link-quality/link-mode-toggle.tsx';
import { LinkModeStore } from '../../../app/features/link-quality/link-mode-store.ts';
import { memoryStore } from '@ferretry/app';

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const newStore = () =>
  new LinkModeStore({
    now: () => 0,
    drops: { snapshot: () => [], subscribe: () => () => undefined },
    storage: memoryStore(),
  });

test('the banner shows only in saver mode, and Change goes to the device settings route', async () => {
  const store = newStore();
  const gone: string[] = [];
  const Banner = linkBannerView(() => ({ mode: store }));
  view = await mount(<Banner navigate={to => void gone.push(to)} />);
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
  const Banner = linkBannerView(() => ({ mode: store }));
  view = await mount(<Banner navigate={to => void gone.push(to)} />);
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
