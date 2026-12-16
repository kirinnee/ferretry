/**
 * THE SLOW-CONNECTION INDICATOR AND ITS STATUS LINE: the mode is always automatic, so the indicator shows only while the
 * detector says slow. It is a small icon, not a full-width banner; a tap opens the measured reason, and a second tap,
 * Escape or a tap outside closes it. "Hide for this visit" lasts until a reload.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { type Mounted, mount } from '@ferretry/app/testing';
import { SLOW_FOR_MS } from '../../../app/features/link-quality/detector.ts';
import {
  LINK_INDICATOR_DETAIL,
  LINK_INDICATOR_LABEL,
  LINK_INDICATOR_TEXT,
  linkIndicatorView,
  linkIndicatorWhy,
  newVisitForTest,
} from '../../../app/features/link-quality/link-indicator.tsx';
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

const icon = () => document.querySelector<HTMLButtonElement>('[data-link-indicator-button]');
const panel = () => document.querySelector('[data-link-indicator-panel]');

const mountIndicator = async (store: LinkModeStore) => {
  const Indicator = linkIndicatorView(() => ({ mode: store }));
  view = await mount(<Indicator />);
};

test('it shows only while the link is measured slow, as one small labelled icon and no banner', async () => {
  const { store, slow, fast } = newStore();
  await mountIndicator(store);
  expect(icon()).toBeNull();
  await act(async () => slow());
  expect(icon()?.getAttribute('aria-label')).toBe(LINK_INDICATOR_LABEL);
  expect(icon()?.getAttribute('aria-expanded')).toBe('false');
  // No words on screen until it is tapped: an icon, not a full-width line.
  expect(view?.container.textContent).toBe('');
  expect(document.querySelector('[data-link-banner]')).toBeNull();
  await act(async () => fast());
  expect(icon()).toBeNull();
});

test('a tap opens the measured reason; a second tap closes it', async () => {
  const { store, slow } = newStore();
  slow();
  await mountIndicator(store);
  await act(async () => icon()?.click());
  expect(icon()?.getAttribute('aria-expanded')).toBe('true');
  expect(panel()?.getAttribute('id')).toBe(icon()?.getAttribute('aria-controls') ?? 'none');
  // One line and an (i): the reason and what the mode does wait behind the (i).
  expect(panel()?.textContent).toContain(LINK_INDICATOR_TEXT);
  expect(panel()?.textContent).not.toContain('Shown because');
  expect(document.querySelector('[data-link-indicator-info]')?.getAttribute('aria-expanded')).toBe('false');
  await act(async () => document.querySelector<HTMLButtonElement>('[data-link-indicator-info]')?.click());
  expect(document.querySelector('[data-link-indicator-info]')?.getAttribute('aria-expanded')).toBe('true');
  expect(document.querySelector('[data-link-indicator-detail]')?.textContent).toContain(LINK_INDICATOR_DETAIL);
  expect(document.querySelector('[data-link-indicator-why]')?.textContent).toBe(
    'Shown because replies take about 1.5\u00a0s.',
  );
  await act(async () => icon()?.click());
  expect(panel()).toBeNull();
  expect(icon()?.getAttribute('aria-expanded')).toBe('false');
});

test('in the phone title bar the panel sits on the bar and ends before the icon, so a second tap on the icon still closes it', async () => {
  const { store, slow } = newStore();
  slow();
  const Indicator = linkIndicatorView(() => ({ mode: store }));
  view = await mount(
    <div data-slot="phone-title">
      <Indicator />
    </div>,
  );
  const bar = document.querySelector<HTMLElement>('[data-slot="phone-title"]');
  bar!.getBoundingClientRect = () => ({ top: 24, bottom: 68 }) as DOMRect;
  // The icon as the 390 px title bar draws it: a 44 px square near the right edge.
  icon()!.getBoundingClientRect = () => ({ top: 24, bottom: 68, left: 300, right: 344 }) as DOMRect;
  await act(async () => icon()?.click());
  const style = (panel() as HTMLElement).style;
  const top = Number.parseFloat(style.top);
  const left = Number.parseFloat(style.left);
  const right = left + Number.parseFloat(style.width);
  // On the bar, not under it: nothing of the panel reaches the page row that starts at the bar's bottom.
  expect(top).toBe(24);
  expect(top + 44).toBeLessThanOrEqual(68);
  // Clear of the icon's box, so the icon is what a second tap lands on, not the panel's info button.
  expect(right).toBeLessThanOrEqual(300);
  expect(left).toBeGreaterThanOrEqual(16);
});

test('Escape closes it and puts focus back on the icon; a tap outside closes it too', async () => {
  const { store, slow } = newStore();
  slow();
  await mountIndicator(store);
  await act(async () => icon()?.click());
  expect(panel()).not.toBeNull();
  await act(async () => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(panel()).toBeNull();
  expect(document.activeElement).toBe(icon());
  await act(async () => icon()?.click());
  await act(async () => void document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })));
  expect(panel()).toBeNull();
});

test('the why line says only what was measured', () => {
  expect(linkIndicatorWhy({ kind: 'slow', medianMs: 900 })).toBe('Shown because replies take about 0.9\u00a0s.');
  expect(linkIndicatorWhy({ kind: 'drops', outages: 2 })).toBe(
    'Shown because the connection dropped 2 times in 5 minutes.',
  );
  expect(linkIndicatorWhy({ kind: 'browser' })).toBe(
    'Shown because this device says its network is slow, or saving data is on.',
  );
});

test('Hide for this visit removes it from every place it is drawn; a reload shows it again while still slow', async () => {
  const { store, slow, fast } = newStore();
  slow();
  const Indicator = linkIndicatorView(() => ({ mode: store }));
  // Drawn twice, as the shell does (the title bar and the menu).
  view = await mount(
    <>
      <Indicator />
      <Indicator />
    </>,
  );
  expect(document.querySelectorAll('[data-link-indicator-button]')).toHaveLength(2);
  await act(async () => icon()?.click());
  await act(async () => document.querySelector<HTMLButtonElement>('[data-link-indicator-info]')?.click());
  await act(async () => document.querySelector<HTMLButtonElement>('[data-link-indicator-hide]')?.click());
  expect(document.querySelectorAll('[data-link-indicator-button]')).toHaveLength(0);
  // The same visit draws again: still hidden.
  await view.unmount();
  view = await mount(<Indicator />);
  expect(icon()).toBeNull();
  // Within the visit, fine and then slow again is a new thing to say.
  await act(async () => fast());
  await act(async () => slow());
  expect(icon()).not.toBeNull();
  // Hidden again, then a reload (a new document): back while the link is still slow.
  await act(async () => icon()?.click());
  await act(async () => document.querySelector<HTMLButtonElement>('[data-link-indicator-info]')?.click());
  await act(async () => document.querySelector<HTMLButtonElement>('[data-link-indicator-hide]')?.click());
  expect(icon()).toBeNull();
  await view.unmount();
  newVisitForTest();
  view = await mount(<Indicator />);
  expect(icon()).not.toBeNull();
});

test('Settings shows one status line and no choices; it says why when saving data', async () => {
  const { store, slow } = newStore();
  view = await mount(<LinkModeStatus source={store} />);
  const status = () => view?.container.querySelector('[data-link-mode-status]')?.textContent;
  expect(status()).toBe('Not saving data now: this connection looks fine.');
  expect(view.container.querySelectorAll('input')).toHaveLength(0);
  await act(async () => slow());
  expect(status()).toBe('Saving data now, because replies take about 1.5\u00a0s.');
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
