import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { registeredDaemonless, type DaemonlessPorts } from '../../../src/connect/provides.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { generated } from '../../../src/generated/surfaces.ts';
import { DeviceLayoutStore } from '../../../src/layout/device-layout.ts';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { App } from '../../../src/shell/app.tsx';
import type { ShellWindow } from '../../../src/shell/context.tsx';
import { LaunchInbox } from '../../../src/shell/launch-links.ts';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { memoryStore } from '../../../src/storage/records.ts';
import type { SurfaceEntry } from '../../../src/surfaces/registry.ts';
import { ThemePreferenceStore } from '../../../src/theme/preferences.ts';
import { interact, mount } from '../../support/dom.ts';
import { CORE, FakeTransport, json } from '../client/fixtures.ts';

/**
 * A LINK TAPPED WITH THE INSTALLED APP OPEN ARRIVES. Chrome hands the running page the address in `launchQueue` and loads
 * nothing; the app root opens it the way an ordinary opening of that address would. Booted over the real Registry half
 * (its `/join` screen declares a path fragment, like Access's `/pair`), with no machine paired.
 */

const registries = generated.surfaces.find(entry => entry.id === 'registry') as SurfaceEntry;
const surfaces: SurfaceEntry[] = [...CORE, registries];
const browser: ShellWindow = {
  matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  document: { documentElement: document.documentElement },
};
const go = (path: string): void => window.history.replaceState({}, '', path);
const armed: (() => void)[] = [];
const address = {
  location: window.location,
  history: window.history,
  addEventListener: (type: 'hashchange', listener: () => void) => {
    armed.push(listener);
    window.addEventListener(type, listener);
  },
};
afterEach(() => {
  go('/');
  for (const listener of armed.splice(0)) window.removeEventListener('hashchange', listener);
});

const CODE = '#v1;code=fy_share_x';
/** What Registry's join screen draws while it starts, and for a link it cannot read (every link here is a fake). */
const JOINING = ['Working…', 'This link does not work'];

async function settle(turns = 20): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) await interact(() => new Promise(resolve => setTimeout(resolve, 5)));
}

/** Turns the app until `there()`, at most 4 s: how long a screen takes to load is the machine's, and the row then says what is missing. */
async function until(there: () => boolean): Promise<void> {
  const end = performance.now() + 4_000;
  while (!there() && performance.now() < end) await settle(1);
}

async function boot(inbox: LaunchInbox | undefined) {
  const storage = memoryStore();
  const registered = registeredDaemonless([registries], {} as DaemonlessPorts);
  const runtime = new ShellRuntime({
    appVersion: '5.1.0',
    surfaces,
    daemons: new DaemonList({ storage: memoryStore(), now: () => 1 }),
    connect: async () => new FakeTransport(() => json({ error: 'none', code: 'not_found' }, 404)),
    daemonless: { views: registered.views, location: () => window.location.href },
    address,
    ...(inbox === undefined ? {} : { launchLinks: inbox }),
  });
  const mounted = await mount(
    <App
      runtime={runtime}
      themes={new ThemePreferenceStore(storage)}
      layouts={new DeviceLayoutStore(storage)}
      browser={browser}
      scroll={new ScrollMemory(null)}
    />,
  );
  return mounted;
}

const drewJoin = (text: string): boolean => JOINING.some(sentence => text.includes(sentence));

describe('a tapped link reaches the running app', () => {
  test('with the app open, the link opens its screen, takes its code, and the code is never in the address or history', async () => {
    go('/app/');
    const inbox = new LaunchInbox(window.location.origin);
    const mounted = await boot(inbox);
    await settle();
    const lengthBefore = window.history.length;
    const writes = [spyOn(window.history, 'pushState'), spyOn(window.history, 'replaceState')];
    const logs = [spyOn(console, 'log'), spyOn(console, 'warn'), spyOn(console, 'error')];
    try {
      await interact(async () => inbox.receive({ targetURL: `${window.location.origin}/join${CODE}` }));
      await until(() => drewJoin(mounted.container.textContent ?? ''));
      expect(window.location.pathname).toBe('/join');
      expect(window.location.hash).toBe('');
      expect(window.history.length).toBe(lengthBefore + 1);
      for (const spy of writes) for (const call of spy.mock.calls) expect(String(call[2] ?? '')).not.toContain('v1;');
      for (const spy of logs) expect(JSON.stringify(spy.mock.calls)).not.toContain('fy_share_x');
      expect(drewJoin(mounted.container.textContent ?? '')).toBe(true);
    } finally {
      for (const spy of [...writes, ...logs]) spy.mockRestore();
      await mounted.unmount();
    }
  });

  test('a link tapped while the app was still starting is opened as soon as it is up', async () => {
    go('/app/');
    const inbox = new LaunchInbox(window.location.origin);
    inbox.receive({ targetURL: `${window.location.origin}/join${CODE}` });
    const mounted = await boot(inbox);
    await until(() => drewJoin(mounted.container.textContent ?? ''));
    expect(window.location.pathname).toBe('/join');
    expect(window.location.hash).toBe('');
    expect(drewJoin(mounted.container.textContent ?? '')).toBe(true);
    await mounted.unmount();
  });

  test('a foreign, a broken or an absent address, and the icon’s own front door, leave the page where it is', async () => {
    go('/app/');
    const inbox = new LaunchInbox(window.location.origin);
    const mounted = await boot(inbox);
    await settle();
    const lengthBefore = window.history.length;
    await interact(async () => {
      inbox.receive({ targetURL: 'https://elsewhere.example.test/join#v1;code=x' });
      inbox.receive({ targetURL: 'not an address' });
      inbox.receive({});
      inbox.receive({ targetURL: `${window.location.origin}/` });
    });
    await settle();
    expect(window.location.pathname).toBe('/app/');
    expect(window.history.length).toBe(lengthBefore);
    await mounted.unmount();
  });

  test('an own-origin path the app has no screen for opens nothing', async () => {
    go('/app/');
    const inbox = new LaunchInbox(window.location.origin);
    const mounted = await boot(inbox);
    await settle();
    const lengthBefore = window.history.length;
    await interact(async () => inbox.receive({ targetURL: `${window.location.origin}/no/such/page${CODE}` }));
    await settle();
    expect(window.location.pathname).toBe('/app/');
    expect(window.history.length).toBe(lengthBefore);
    await mounted.unmount();
  });

  test('with no launch inbox (a browser without launchQueue) nothing is mounted and nothing changes', async () => {
    go('/app/');
    const mounted = await boot(undefined);
    await settle();
    expect(window.location.pathname).toBe('/app/');
    await mounted.unmount();
  });
});
