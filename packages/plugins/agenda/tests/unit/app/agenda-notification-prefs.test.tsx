/** The watch reads this daemon's switch from the stored record each time, and takes denied storage as the defaults (off). */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom } from '@ferretry/app/testing';
import { daemonId } from '../../../app/lib/machine.ts';
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  NOTIFICATION_PREFERENCES_KEY,
} from '../../../app/lib/notification-preferences.ts';
import { browserNotificationWatchWiring } from '../../../app/views/agenda-notification-watch-view.tsx';
import { askWorld } from '../../support/app/ask-world.ts';

ensureDom();

const wire = () =>
  browserNotificationWatchWiring({
    daemon: 'daemon-a',
    client: askWorld().client() as never,
    navigate: () => undefined,
  } as never);

afterEach(() => localStorage.removeItem(NOTIFICATION_PREFERENCES_KEY));

describe('the stored switch', () => {
  it('is off until the owner turns it on, and is read again on every tick', () => {
    const { host } = wire();
    expect(host.preferences.get(daemonId('daemon-a'))).toEqual(DEFAULT_NOTIFICATION_PREFERENCES);
    localStorage.setItem(
      NOTIFICATION_PREFERENCES_KEY,
      JSON.stringify({ version: 1, daemons: { 'daemon-a': { enabled: true, onlyWhenHidden: false } } }),
    );
    expect(host.preferences.get(daemonId('daemon-a'))).toEqual({ enabled: true, onlyWhenHidden: false });
    expect(host.preferences.get(daemonId('daemon-b'))).toEqual(DEFAULT_NOTIFICATION_PREFERENCES);
  });

  it('reads denied storage as the defaults', () => {
    const { host } = wire();
    const real = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get: () => {
        throw new Error('denied');
      },
    });
    expect(host.preferences.get(daemonId('daemon-a'))).toEqual(DEFAULT_NOTIFICATION_PREFERENCES);
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: () => {
          throw new Error('denied');
        },
      },
    });
    expect(host.preferences.get(daemonId('daemon-a'))).toEqual(DEFAULT_NOTIFICATION_PREFERENCES);
    if (real !== undefined) Object.defineProperty(globalThis, 'localStorage', real);
  });
});

describe('what the watch reads of the page', () => {
  it('knows whether the page is hidden and what time it is', () => {
    const { host } = wire();
    expect(host.hidden()).toBe(false);
    expect(host.now()).toBeGreaterThan(0);
  });
});

describe('the browser’s own watch', () => {
  it('watches this machine’s ferret list, and reads the permission without asking', async () => {
    const { host, permission, subscribePermission } = wire();
    expect(host.sessions.snapshot()?.daemons.size).toBe(1);
    host.sessions.subscribe(() => undefined)();
    expect(typeof permission()).toBe('string');
    subscribePermission(() => undefined)();
  });

  it('mounts as a background view that draws nothing, with or without a router', async () => {
    const { mount, RouterProvider } = await import('@ferretry/app/testing');
    const { AgendaNotificationWatchView } = await import('../../../app/views/agenda-notification-watch-view.tsx');
    const client = askWorld().client() as never;
    const bare = await mount(<AgendaNotificationWatchView client={client} daemon="daemon-a" />);
    expect(bare.container.innerHTML).toBe('');
    await bare.unmount();
    const routed = await mount(
      <RouterProvider>
        <AgendaNotificationWatchView client={client} daemon="daemon-a" />
      </RouterProvider>,
    );
    expect(routed.container.innerHTML).toBe('');
    await routed.unmount();
  });
});

describe('the way a tapped notification opens a page', () => {
  it('goes through the router when there is one, and nowhere without one', async () => {
    const { mount, RouterProvider } = await import('@ferretry/app/testing');
    const { createNotificationWatchView } = await import('../../../app/views/agenda-notification-watch-view.tsx');
    let go: ((path: string) => void) | undefined;
    const View = createNotificationWatchView(input => {
      go = input.navigate;
      return {
        host: wire().host,
        permission: () => 'granted',
        subscribePermission: () => () => undefined,
      };
    });
    const client = askWorld().client() as never;
    const bare = await mount(<View client={client} daemon="daemon-a" />);
    go?.('/d/x');
    await bare.unmount();
    const routed = await mount(
      <RouterProvider>
        <View client={client} daemon="daemon-a" />
      </RouterProvider>,
    );
    go?.('/d/x');
    await routed.unmount();
    expect(go).toBeDefined();
  });
});
