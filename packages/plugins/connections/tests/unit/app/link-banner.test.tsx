/**
 * THE SLOW-CONNECTION BANNER AND ITS SWITCH, as the frame draws them: the banner shows only in saver mode, says the one
 * line, and links to the switch; the switch writes the device's setting.
 */
import { afterEach, expect, test } from 'bun:test';
import { deviceSettingsHref } from '@ferretry/app';
import { act } from 'react';
import { type Mounted, mount } from '@ferretry/app/testing';
import { LINK_BANNER_TEXT, linkBannerView } from '../../../app/features/link-quality/link-banner.tsx';
import { LinkModeToggle } from '../../../app/features/link-quality/link-mode-toggle.tsx';
import { LinkModeStore } from '../../../app/features/link-quality/link-mode-store.ts';
import { memoryStore } from '@ferretry/app';

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const DAEMON = 'fy_daemon_a';
const list = {
  daemons: [
    {
      daemon: DAEMON,
      machine: 'a-host',
      deviceId: 'd',
      address: 'https://daemon.test',
      carriers: [],
      pairedAt: 1,
      lastSelectedAt: 1,
    },
  ],
  selected: DAEMON,
};
const daemons = { snapshot: () => list, subscribe: () => () => undefined } as never;

const newStore = () =>
  new LinkModeStore({
    now: () => 0,
    drops: { snapshot: () => [], subscribe: () => () => undefined },
    storage: memoryStore(),
  });

test('the banner shows only in saver mode, and its link goes to This device settings', async () => {
  const store = newStore();
  const gone: string[] = [];
  const Banner = linkBannerView(() => ({ mode: store, daemons }));
  view = await mount(<Banner navigate={to => void gone.push(to)} />);
  expect(view.container.querySelector('[data-link-banner]')).toBeNull();

  await act(async () => store.setSetting('on'));
  const banner = view.container.querySelector('[data-link-banner]');
  expect(banner?.textContent).toContain(LINK_BANNER_TEXT);
  const link = view.container.querySelector<HTMLAnchorElement>('[data-link-banner-link]');
  expect(link?.getAttribute('href')).toBe(deviceSettingsHref(DAEMON));
  await act(async () => link?.click());
  expect(gone).toEqual([deviceSettingsHref(DAEMON)]);

  await act(async () => store.setSetting('off'));
  expect(view.container.querySelector('[data-link-banner]')).toBeNull();
});

test('a banner with no paired machine says the line and offers no link', async () => {
  const store = newStore();
  store.setSetting('on');
  const none = { daemons: [], selected: undefined };
  const empty = { snapshot: () => none, subscribe: () => () => undefined } as never;
  const Banner = linkBannerView(() => ({ mode: store, daemons: empty }));
  view = await mount(<Banner navigate={() => undefined} />);
  expect(view.container.querySelector('[data-link-banner]')).not.toBeNull();
  expect(view.container.querySelector('[data-link-banner-link]')).toBeNull();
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
