import { afterEach, describe, expect, test } from 'bun:test';
import { implementApp, type Manifest } from '@ferretry/kernel/manifest';
import { useState } from 'react';
import type { TransportRequest } from '../../../src/client/transport.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { DeviceLayoutStore } from '../../../src/layout/device-layout.ts';
import { App } from '../../../src/shell/app.tsx';
import {
  BANNER_ORDER,
  type BannerId,
  BannerQueue,
  BannerQueueProvider,
  DEVICE_BANNER_SCOPE,
  useBanner,
  useSetupHold,
} from '../../../src/shell/banner-queue.ts';
import type { ShellWindow } from '../../../src/shell/context.tsx';
import { daemonOfClient } from '../../../src/connect/daemon-of.ts';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { memoryStore } from '../../../src/storage/records.ts';
import type { SurfaceEntry } from '../../../src/surfaces/registry.ts';
import { ThemePreferenceStore } from '../../../src/theme/preferences.ts';
import { interact, mount } from '../../support/dom.ts';
import { CORE, FakeTransport, inventoryOf, json } from '../client/fixtures.ts';

/**
 * ONE BANNER AT A TIME, MOST IMPORTANT FIRST, AND SETUP HOLDS THE MACHINE'S PAGE (several banners on one page were far too much).
 *
 * The queue is the one arbiter every banner asks (`banner-queue.ts`). These rows prove its rules on plain values, on
 * components that ask it, and on the real machine home with a setup rail holding it.
 */

const storage = () => {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
};

describe('the queue: one banner at a time, in one written order', () => {
  test('the order is security before comforts: locked, confirm, passkey, new device, slow link, notifications, name, update', () => {
    expect(BANNER_ORDER).toEqual([
      'unlock',
      'crowded',
      'behind',
      'confirm',
      'passkey',
      'new-device',
      'slow-link',
      'notifications',
      'name',
      'update',
    ]);
  });

  test('a part of a page that wants one confirmation waits behind a lock and is in front of every other banner', () => {
    const queue = new BannerQueue(storage);
    queue.claim('d1', 'passkey');
    queue.claim('d1', 'confirm');
    expect(queue.current('d1')).toBe('confirm');
    queue.claim('d1', 'unlock');
    expect(queue.current('d1')).toBe('unlock');
  });

  test('a device banner takes its turn against every machine, and a dismissal can be taken back', () => {
    const queue = new BannerQueue(storage);
    queue.claim('d1', 'notifications');
    queue.claim(DEVICE_BANNER_SCOPE, 'slow-link');
    // In front of the machine's own comfort banner, whichever machine is open; and it waits behind a lock.
    expect(queue.current('d1')).toBe('slow-link');
    expect(queue.current('d2')).toBe('slow-link');
    queue.claim('d1', 'unlock');
    expect(queue.current('d1')).toBe('unlock');
    expect(queue.current(DEVICE_BANNER_SCOPE)).toBe('unlock');
    queue.dismiss(DEVICE_BANNER_SCOPE, 'slow-link');
    expect(queue.isDismissed(DEVICE_BANNER_SCOPE, 'slow-link')).toBe(true);
    queue.restore(DEVICE_BANNER_SCOPE, 'slow-link');
    expect(queue.isDismissed(DEVICE_BANNER_SCOPE, 'slow-link')).toBe(false);
  });

  test('the most important banner has the turn, whatever order they asked in', () => {
    const queue = new BannerQueue(storage);
    queue.claim('d1', 'update');
    queue.claim('d1', 'notifications');
    queue.claim('d1', 'passkey');
    expect(queue.current('d1')).toBe('passkey');
  });

  test('the next banner takes its turn when the one in front is handled', () => {
    const queue = new BannerQueue(storage);
    queue.claim('d1', 'notifications');
    const release = queue.claim('d1', 'passkey');
    expect(queue.current('d1')).toBe('passkey');
    release();
    expect(queue.current('d1')).toBe('notifications');
  });

  test('a banner on one machine never holds up another machine', () => {
    const queue = new BannerQueue(storage);
    queue.claim('d1', 'unlock');
    queue.claim('d2', 'name');
    expect(queue.current('d1')).toBe('unlock');
    expect(queue.current('d2')).toBe('name');
  });

  test('a dismissal is remembered on this device, per machine', () => {
    const memory = storage();
    const queue = new BannerQueue(() => memory);
    queue.dismiss('d1', 'notifications');
    expect(queue.isDismissed('d1', 'notifications')).toBe(true);
    expect(queue.isDismissed('d2', 'notifications')).toBe(false);
    expect(new BannerQueue(() => memory).isDismissed('d1', 'notifications')).toBe(true);
  });

  test('a store that refuses still lets the banner go for this page', () => {
    const refusing = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    const queue = new BannerQueue(() => refusing);
    queue.dismiss('d1', 'name');
    expect(queue.isDismissed('d1', 'name')).toBe(true);
  });

  test('while setup holds the machine, no banner has a turn; when it lets go, they queue as before', () => {
    const queue = new BannerQueue(storage);
    queue.claim('d1', 'passkey');
    const letGo = queue.hold('d1', 'onboarding.first-run-stepper');
    expect(queue.holder('d1')).toBe('onboarding.first-run-stepper');
    expect(queue.current('d1')).toBeUndefined();
    expect(queue.holder('d2')).toBeUndefined();
    letGo();
    expect(queue.current('d1')).toBe('passkey');
  });
});

/** A banner that asks the queue for its turn and draws only when it has it. */
function Banner({
  id,
  wanted = true,
  daemon = 'd1',
}: {
  readonly id: BannerId;
  readonly wanted?: boolean;
  readonly daemon?: string;
}) {
  const { turn, dismiss } = useBanner(daemon, id, wanted);
  return turn ? (
    <p data-testid={`banner-${id}`}>
      {id}
      <button type="button" data-testid={`dismiss-${id}`} onClick={dismiss}>
        x
      </button>
    </p>
  ) : null;
}

const shown = (container: Element): string[] =>
  [...container.querySelectorAll('[data-testid^="banner-"]')].map(node => node.getAttribute('data-testid') ?? '');

describe('banners that ask the queue', () => {
  test('three banners that all want to show: only the most important one draws, and the rest follow as it is dismissed', async () => {
    const queue = new BannerQueue(storage);
    const view = await mount(
      <BannerQueueProvider value={queue}>
        <Banner id="update" />
        <Banner id="notifications" />
        <Banner id="passkey" />
      </BannerQueueProvider>,
    );
    expect(shown(view.container)).toEqual(['banner-passkey']);
    await interact(() => (view.container.querySelector('[data-testid="dismiss-passkey"]') as HTMLElement).click());
    expect(shown(view.container)).toEqual(['banner-notifications']);
    await interact(() =>
      (view.container.querySelector('[data-testid="dismiss-notifications"]') as HTMLElement).click(),
    );
    expect(shown(view.container)).toEqual(['banner-update']);
    await view.unmount();
  });

  test('a banner with nothing to say takes no turn: the next one shows', async () => {
    const queue = new BannerQueue(storage);
    const view = await mount(
      <BannerQueueProvider value={queue}>
        <Banner id="passkey" wanted={false} />
        <Banner id="notifications" />
      </BannerQueueProvider>,
    );
    expect(shown(view.container)).toEqual(['banner-notifications']);
    await view.unmount();
  });

  test('a LINE (wanted: false) claims no turn, yet reads and makes the same dismissals as the banner', async () => {
    const queue = new BannerQueue(storage);
    let line: ReturnType<typeof useBanner> | undefined;
    function Line() {
      line = useBanner('alpha', 'notifications', false);
      return <p data-testid="line">{line.dismissed ? 'gone' : 'here'}</p>;
    }
    const view = await mount(
      <BannerQueueProvider value={queue}>
        <Line />
        <Banner daemon="alpha" id="update" />
      </BannerQueueProvider>,
    );
    // The line holds nobody back: the update banner has its turn.
    expect(queue.current('alpha')).toBe('update');
    expect(view.container.querySelector('[data-testid="line"]')?.textContent).toBe('here');
    await interact(() => line?.dismiss());
    expect(view.container.querySelector('[data-testid="line"]')?.textContent).toBe('gone');
    expect(queue.isDismissed('alpha', 'notifications')).toBe(true);
    // A dismissal made by a banner counts for the line.
    const other = new BannerQueue(storage);
    other.dismiss('alpha', 'notifications');
    const second = await mount(
      <BannerQueueProvider value={other}>
        <Line />
      </BannerQueueProvider>,
    );
    expect(second.container.querySelector('[data-testid="line"]')?.textContent).toBe('gone');
    await second.unmount();
    await view.unmount();
  });

  test('a banner with no machine shows nothing', async () => {
    const view = await mount(
      <BannerQueueProvider value={new BannerQueue(storage)}>
        <NoMachine />
      </BannerQueueProvider>,
    );
    expect(shown(view.container)).toEqual([]);
    await view.unmount();
  });
});

function NoMachine() {
  const { turn } = useBanner(undefined, 'unlock', true);
  return turn ? <p data-testid="banner-unlock">locked</p> : null;
}

// A machine home with a setup rail (it holds the page while setup is open) and another plugin's panel and banner.
const railManifest = {
  id: 'rail',
  title: 'Rail',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['view'],
  ui: { panels: [{ id: 'setup-rail', slot: 'daemon.status', order: 1 }] },
} as unknown as Manifest;
const railApp = implementApp(railManifest, {
  build: ({ client }) => ({
    screens: {},
    panels: {
      'setup-rail': function SetupRail() {
        const [open, setOpen] = useState(true);
        useSetupHold(daemonOfClient(client), 'rail.setup-rail', open);
        return (
          <section data-testid="rail">
            Get this machine ready
            <button type="button" data-testid="skip" onClick={() => setOpen(false)}>
              Skip for now
            </button>
          </section>
        );
      },
    },
  }),
});
const restManifest = {
  id: 'rest',
  title: 'Rest',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['view'],
  ui: {
    panels: [
      { id: 'connection', slot: 'daemon.status', order: 20 },
      { id: 'notice', slot: 'daemon.status', order: 30 },
    ],
  },
} as unknown as Manifest;
const restApp = implementApp(restManifest, {
  build: ({ client }) => ({
    screens: {},
    panels: {
      connection: () => <p data-testid="connection">Connection</p>,
      notice: () => <Banner id="notifications" daemon={daemonOfClient(client) ?? 'none'} />,
    },
  }),
});
const entry = (manifest: Manifest, app: SurfaceEntry['app']): SurfaceEntry => ({
  id: manifest.id,
  title: manifest.title,
  core: false,
  contract: `h-${manifest.id}`,
  consumes: [],
  manifest,
  app,
});
const surfaces: SurfaceEntry[] = [...CORE, entry(railManifest, railApp), entry(restManifest, restApp)];
const browser: ShellWindow = {
  matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  document: { documentElement: document.documentElement },
};
afterEach(() => window.history.replaceState({}, '', '/'));

describe('the machine home while setup is open', () => {
  test('shows ONLY the setup rail; skipping brings back the rest, and the banner takes its turn', async () => {
    window.history.replaceState({}, '', '/d/d1');
    const transport = new FakeTransport((request: TransportRequest) => {
      if (request.path === '/v1/plugins') return json(inventoryOf(surfaces, {}));
      if (request.path === '/v1/health') return json({ protocol: 1, version: '5.0.0' });
      return json({ error: 'none', code: 'not_found' }, 404);
    });
    const memory = memoryStore();
    const daemons = new DaemonList({ storage: memory, now: () => 1 });
    daemons.add({ daemon: 'd1', machine: 'laptop', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
    const runtime = new ShellRuntime({ appVersion: '5.1.0', surfaces, daemons, connect: async () => transport });
    const view = await mount(
      <App
        runtime={runtime}
        themes={new ThemePreferenceStore(memory)}
        layouts={new DeviceLayoutStore(memory)}
        browser={browser}
        scroll={new ScrollMemory(null)}
      />,
    );
    const settle = async (): Promise<void> => {
      for (let i = 0; i < 10; i += 1) await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
    };
    await settle();
    // Setup is open: the rail, and nothing else on the page (no connection panel, no banner).
    expect(view.container.querySelector('[data-testid="rail"]')).not.toBeNull();
    expect(view.container.querySelector('[data-testid="connection"]')).toBeNull();
    expect(shown(view.container)).toEqual([]);
    // Skipped: the rail lets go, the page shows the rest and the one banner has its turn.
    await interact(() => (view.container.querySelector('[data-testid="skip"]') as HTMLElement).click());
    await settle();
    expect(view.container.querySelector('[data-testid="connection"]')).not.toBeNull();
    expect(shown(view.container)).toEqual(['banner-notifications']);
    await view.unmount();
  });
});
