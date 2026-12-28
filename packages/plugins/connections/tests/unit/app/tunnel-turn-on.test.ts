/**
 * TURNING ON A MACHINE'S TUNNEL FROM SETTINGS › CONNECTION: the button is there while the tunnel is off, whatever this
 * device is set to; the card then says what became of it; and the page that turned it on moves to it by itself.
 */
import { afterEach, expect, test } from 'bun:test';
import {
  installManualClock,
  interact,
  type ManualClock,
  type Mounted,
  mount,
  must,
  noteClientDaemon,
  WithSlotPanels,
} from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { createElement, type FunctionComponent } from 'react';
import {
  CarrierPreferenceSelector,
  tunnelSwitchOffer,
} from '../../../app/features/carrier/carrier-preference-selector.tsx';
import { type ConnectionMeasurements, buildConnectionsApp } from '../../../app/index.ts';
import { type CarrierPreference, CarrierPreferenceStore } from '../../../app/lib/carrier-preference.ts';
import type { ConnectionChoice, ConnectionMethod } from '../../../app/lib/connection.ts';
import { TunnelSwitchStore } from '../../../app/lib/tunnel-switch.ts';
import {
  TUNNEL_OFF_SENTENCE,
  TUNNEL_PROGRAM_CHANGED,
  TUNNEL_PROGRAM_MISSING,
  TUNNEL_PROGRAM_SLOT,
  type TunnelStatusView,
} from '../../../contract/index.ts';
import { cloudflaredRemedy } from '../../../daemon/lib/tunnel/connector.ts';
import manifest from '../../../manifest.ts';

const DAEMON = `fy_daemon_${'A'.repeat(43)}`;
const OFF: TunnelStatusView = {
  enabled: false,
  explicit: false,
  state: 'off',
  tunnelUrl: null,
  sentence: TUNNEL_OFF_SENTENCE,
};
const view = (state: TunnelStatusView['state'], sentence = `Tunnel: ${state}`): TunnelStatusView => ({
  enabled: true,
  explicit: true,
  state,
  tunnelUrl: state === 'up' ? 'https://k3x9.tunnels.example.com' : null,
  sentence,
});
const MISSING = view('unavailable', `Tunnel: on, but unavailable — ${cloudflaredRemedy(TUNNEL_PROGRAM_MISSING)}`);

let clock: ManualClock | null = null;
afterEach(() => {
  clock?.restore();
  clock = null;
});

const text = (mounted: Mounted): string => mounted.container.textContent ?? '';
const buttonIn = (mounted: Mounted, label: string): HTMLElement | undefined =>
  [...mounted.container.querySelectorAll<HTMLElement>('button')].find(each => each.textContent?.includes(label));
const press = async (mounted: Mounted, label: string): Promise<void> => {
  const button = must(buttonIn(mounted, label), `button ${label}`);
  await interact(async () => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    for (let turn = 0; turn < 10; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
  });
};

const selector = (
  value: 'default' | CarrierPreference,
  tunnel: TunnelStatusView,
  extra: { useNow?: () => void } = {},
) =>
  createElement(CarrierPreferenceSelector, {
    legend: 'Connection preference',
    value,
    onChange: () => undefined,
    availability: {
      webrtc: true,
      tunnelPublished: false,
      tunnel: tunnelSwitchOffer(
        { kind: 'known', view: tunnel },
        async () => ({ kind: 'applied' }),
        async () => undefined,
        extra,
      ),
    },
  });

test('while the tunnel is off "Turn on" is there under every setting, the default included', async () => {
  for (const value of ['default', 'auto', 'tunnel', 'webrtc', 'relay'] as const) {
    const mounted = await mount(selector(value, OFF));
    expect(buttonIn(mounted, 'Turn on'), value).toBeDefined();
    // Only where the choice made here never dials a tunnel does it say so.
    const unused = mounted.container.querySelector('[data-tunnel-unused-here]')?.textContent ?? '';
    expect(unused.includes('will not use the tunnel'), value).toBe(value === 'webrtc' || value === 'relay');
    expect(text(mounted)).not.toContain('Choose Auto');
    await mounted.unmount();
  }
});

test('a machine without cloudflared says what is missing and how to get it, and offers to try again', async () => {
  const mounted = await mount(selector('default', MISSING));
  // Nothing is broken, so nothing is said in red; with no press placed the other ways stand open.
  expect(text(mounted)).toContain('The tunnel needs a program: cloudflared');
  expect(mounted.container.querySelector('[role="alert"]')).toBeNull();
  expect(mounted.container.querySelector<HTMLDetailsElement>('[data-tunnel-other-ways]')?.open).toBe(true);
  expect(text(mounted)).toContain('brew install cloudflared');
  // Installed where the daemon does not look gives the same answer, so the way out of that is said too.
  expect(text(mounted)).toContain('FY_CLOUDFLARED');
  expect(mounted.container.querySelector('a[href*="cloudflare-tunnel/downloads"]')).not.toBeNull();
  expect(buttonIn(mounted, 'Check again')).toBeDefined();
  await mounted.unmount();
});

/** The testing wrapper, whose children come as createElement's own argument here. */
const SlotPanels = WithSlotPanels as unknown as FunctionComponent<{
  readonly slots: Readonly<Record<string, readonly object[]>>;
}>;

test('the card offers the press where it is placed, and an install tries the tunnel again once', async () => {
  let turnedOn = 0;
  let answer: 'applied' | 'held' = 'applied';
  let handed: { onInstalled?: () => Promise<void>; onState?: (state: string) => void } = {};
  const card = (daemon: string | undefined) =>
    createElement(
      SlotPanels,
      {
        slots: {
          [TUNNEL_PROGRAM_SLOT]: [
            {
              plugin: 'onboarding',
              id: 'tunnel-program',
              view: (props: object) => {
                handed = props;
                return createElement('p', { 'data-fake-press': '' });
              },
            },
          ],
        },
      },
      createElement(CarrierPreferenceSelector, {
        legend: 'Connection preference',
        value: 'default',
        onChange: () => undefined,
        availability: {
          webrtc: true,
          tunnelPublished: false,
          tunnel: tunnelSwitchOffer(
            { kind: 'known', view: MISSING },
            async () => {
              turnedOn += 1;
              return { kind: answer };
            },
            async () => undefined,
            { daemon },
          ),
        },
      }),
    );
  const mounted = await mount(card(DAEMON));
  expect(mounted.container.querySelector('[data-fake-press]')).not.toBeNull();
  expect(turnedOn).toBe(0);
  // One closed line under the press; out of sight, its place kept, while the press works; open once it failed or draws nothing.
  const ways = () => mounted.container.querySelector<HTMLDetailsElement>('[data-tunnel-other-ways]');
  const look = async (state: string) => {
    await interact(async () => handed.onState?.(state));
    return [ways()?.open, ways()?.classList.contains('invisible')];
  };
  expect(ways()?.open).toBe(false);
  expect(await look('ready')).toEqual([false, false]);
  expect(await look('installing')).toEqual([false, true]);
  expect(await look('failed')).toEqual([true, false]);
  expect(await look('installing')).toEqual([true, true]);
  expect(await look('ready')).toEqual([false, false]);
  expect(await look('none')).toEqual([true, false]);
  await interact(async () => handed.onInstalled?.());
  expect(turnedOn).toBe(1);
  // The computer holds the switch for the owner's OK: the card says so and how, and it is no failure.
  answer = 'held';
  await interact(async () => handed.onInstalled?.());
  expect(mounted.container.querySelector('[data-tunnel-held]')).not.toBeNull();
  expect(mounted.container.querySelector('[role="alert"]')).toBeNull();
  await mounted.unmount();
  // Where the page cannot say which machine: the sentence and the link stand alone.
  const without = await mount(card(undefined));
  expect(without.container.querySelector('[data-fake-press]')).toBeNull();
  expect(without.container.querySelector('a[href*="cloudflare-tunnel/downloads"]')).not.toBeNull();
  await without.unmount();
});

test('a copy that was changed is said as that, not as "not found"', async () => {
  const mounted = await mount(
    selector(
      'default',
      view('unavailable', `Tunnel: on, but unavailable — ${cloudflaredRemedy(TUNNEL_PROGRAM_CHANGED)}`),
    ),
  );
  expect(mounted.container.querySelector('[role="alert"]')?.textContent).toContain('was changed on this machine');
  await mounted.unmount();
});

test('a tunnel that cannot run for another reason keeps the machine’s own words', async () => {
  const mounted = await mount(selector('auto', view('unavailable', 'Tunnel: on, but unavailable — the port is taken')));
  expect(mounted.container.querySelector('[role="alert"]')?.textContent).toBe(
    'The tunnel cannot start on this machine',
  );
  expect(mounted.container.querySelector('[data-tunnel-remedy]')?.textContent).toBe('the port is taken');
  expect(text(mounted)).not.toContain('brew install');
  await mounted.unmount();
});

const method = (kind: 'relay' | 'tunnel' | 'direct'): ConnectionMethod =>
  kind === 'relay'
    ? { kind, relayUrl: 'https://relay.example', operator: 'hosted' }
    : kind === 'tunnel'
      ? { kind, tunnelUrl: 'https://k3x9.tunnels.example.com' }
      : { kind, daemonUrl: 'https://box.example' };

/** The Connection setting of one machine, over a scripted daemon and a scripted router. */
async function page(options: {
  chosen?: CarrierPreference;
  carrying?: 'relay' | 'direct';
  answers: TunnelStatusView[];
  /** The switch waits for the owner until `approve()` is called. */
  held?: boolean;
  /** What the machine says at first. */
  start?: TunnelStatusView;
  /** The machine has not answered which carriers it publishes. */
  silent?: boolean;
  /** How many questions about the tunnel find no way to the machine first. */
  lost?: number;
}) {
  clock = installManualClock();
  let last = options.start ?? OFF;
  const asked: string[] = [];
  let held = options.held === true;
  let lost = options.lost ?? 0;
  let approved = false;
  const tunnelSwitch = new TunnelSwitchStore({
    control: async (_daemon, _url, init) => {
      asked.push(init.method ?? 'GET');
      lost -= 1;
      if (lost >= 0) throw new Error('no free place');
      if (init.method === 'PUT' && held) return Response.json({ held: ['x'], view: OFF }, { status: 202 });
      if (init.method === 'PUT' || last.enabled || approved) last = options.answers.shift() ?? last;
      return Response.json(last);
    },
  });
  let choice: ConnectionChoice | undefined = {
    ok: true,
    method: method(options.carrying ?? 'relay'),
    reason: 'x',
    passedOver: [],
  };
  const listeners = new Set<() => void>();
  const walked: string[] = [];
  const router: ConnectionMeasurements & { carry(kind: 'relay' | 'tunnel' | undefined): void } = {
    choice: () => choice,
    connecting: () => choice === undefined,
    rewalk: daemon => void walked.push(daemon),
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    carry: kind => {
      choice = kind && { ok: true, method: method(kind), reason: 'x', passedOver: [] };
      for (const listener of listeners) listener();
    },
  };
  const client = {
    call: async () => (options.silent === true ? await new Promise(() => undefined) : { carriers: [] }),
    subscribe: () => () => undefined,
  } as unknown as PluginClient;
  noteClientDaemon(client, DAEMON);
  const preferences = new CarrierPreferenceStore({
    getItem: () => (options.chosen === undefined ? null : JSON.stringify({ [DAEMON]: options.chosen })),
    setItem: () => undefined,
  });
  const app = buildConnectionsApp(
    { client, manifest } as unknown as Parameters<typeof buildConnectionsApp>[0],
    router,
    preferences,
    { tunnelSwitch, webrtc: undefined },
  );
  const mounted = await mount(createElement(app.settings.connection));
  const later = (ms: number): Promise<void> =>
    interact(async () => {
      clock?.advance(ms);
      for (let turn = 0; turn < 10; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
    });
  await later(0);
  const approve = (): void => {
    held = false;
    approved = true;
  };
  const answer = (next: TunnelStatusView): void => {
    last = next;
  };
  return { mounted, later, asked, walked, router, approve, answer };
}

test('after "Turn on" the card says it is coming, asks until it is up, and the page on the relay moves over once', async () => {
  const p = await page({ answers: [view('provisioning'), view('connecting'), view('up')] });
  await press(p.mounted, 'Turn on');
  expect(text(p.mounted)).toContain('The tunnel is connecting…');
  await p.later(2_000);
  expect(p.walked).toEqual([]);
  expect(text(p.mounted)).toContain('This page changes over to it by itself.');
  await p.later(2_000);
  expect(p.walked).toEqual([DAEMON]);
  // Up, but the page is still on the relay: it is asked slowly, and the page can be moved by hand.
  const asks = p.asked.length;
  await p.later(10_000);
  await p.later(10_000);
  expect(p.asked.length).toBe(asks + 2);
  expect(p.walked).toEqual([DAEMON]);
  expect(text(p.mounted)).toContain('The tunnel is on, but this page still uses the relay');
  await press(p.mounted, 'Use the tunnel');
  expect(p.walked).toEqual([DAEMON, DAEMON]);
  // While it moves nothing carries it: the card stays, or on a phone the option above slides under the finger.
  await interact(() => p.router.carry(undefined));
  expect(text(p.mounted)).toContain('Connecting…');
  expect(p.mounted.container.querySelector('[data-tunnel-state="arrived"]')?.textContent).toBe('The tunnel is on');
  // The end is said where the button was pressed: on a phone the connection card is above the fold by then.
  await interact(() => p.router.carry('tunnel'));
  expect(text(p.mounted)).toContain('The tunnel is on, and this page uses it now');
  // On the tunnel nothing asks any more.
  const settled = p.asked.length;
  await p.later(20_000);
  expect(p.asked.length).toBe(settled);
  await p.mounted.unmount();
});

test('a page that is not on the relay, or is set never to use a tunnel, is not moved', async () => {
  for (const options of [{ carrying: 'direct' }, { chosen: 'relay' }, { chosen: 'webrtc' }] as const) {
    const p = await page({ ...options, answers: [view('connecting'), view('up')] });
    await press(p.mounted, 'Turn on');
    expect(text(p.mounted)).not.toContain('changes over to it by itself');
    await p.later(2_000);
    expect(p.walked).toEqual([]);
    expect(buttonIn(p.mounted, 'Use the tunnel')).toBeUndefined();
    const end = p.mounted.container.querySelector('[data-tunnel-state="arrived"]')?.textContent;
    expect(end).toStartWith('The tunnel is on');
    expect(end?.includes('will not use the tunnel')).toBe('chosen' in options);
    await p.mounted.unmount();
    clock?.restore();
  }
});

test('a machine without cloudflared: "Turn on" ends in what is missing, and "Check again" asks the machine again', async () => {
  const p = await page({ answers: [MISSING, view('provisioning')] });
  await press(p.mounted, 'Turn on');
  expect(text(p.mounted)).toContain('The tunnel needs a program: cloudflared');
  await p.later(20_000);
  expect(p.asked.filter(each => each === 'PUT').length).toBe(1);
  await press(p.mounted, 'Check again');
  expect(p.asked.filter(each => each === 'PUT').length).toBe(2);
  expect(text(p.mounted)).toContain('The tunnel is connecting…');
  await p.mounted.unmount();
});

test('a switch the owner approves on another device is noticed while the card waits, and the page moves', async () => {
  const p = await page({ answers: [view('up')], held: true });
  await press(p.mounted, 'Turn on');
  expect(p.mounted.container.querySelector('[data-tunnel-held]')).not.toBeNull();
  await p.later(5_000);
  expect(p.walked).toEqual([]);
  p.approve();
  await p.later(5_000);
  expect(p.mounted.container.querySelector('[data-tunnel-held]')).toBeNull();
  expect(p.walked).toEqual([DAEMON]);
  await p.mounted.unmount();
});

test('a tunnel that was up before the screen opened gets no card, and nothing is claimed before the machine answers', async () => {
  const p = await page({ answers: [], start: view('up'), silent: true });
  await interact(() => p.router.carry('tunnel'));
  expect(p.mounted.container.querySelector('[data-tunnel-state]')).toBeNull();
  expect(text(p.mounted)).not.toContain('This machine has no tunnel yet.');
  await p.mounted.unmount();
});

test('a tunnel switched off at the machine while the page is on it: back on the relay, the page asks and offers it again', async () => {
  const p = await page({ answers: [], start: view('up') });
  await interact(() => p.router.carry('tunnel'));
  const asks = p.asked.length;
  p.answer(OFF);
  await interact(() => p.router.carry('relay'));
  await p.later(0);
  expect(p.asked.length).toBe(asks + 1);
  expect(text(p.mounted)).not.toContain('The tunnel is on');
  expect(buttonIn(p.mounted, 'Turn on')).toBeDefined();
  await p.mounted.unmount();
});

test('a first question that found no way to the machine is asked again, and the offer comes', async () => {
  const p = await page({ answers: [], lost: 2 });
  expect(buttonIn(p.mounted, 'Turn on')).toBeUndefined();
  await p.later(10_000);
  expect(buttonIn(p.mounted, 'Turn on')).toBeUndefined();
  await p.later(10_000);
  expect(buttonIn(p.mounted, 'Turn on')).toBeDefined();
  expect(p.asked.length).toBe(3);
  await p.later(20_000);
  expect(p.asked.length).toBe(3);
  await p.mounted.unmount();
});

test('leaving the screen stops the asking', async () => {
  const p = await page({ answers: [view('connecting')] });
  await press(p.mounted, 'Turn on');
  await p.mounted.unmount();
  const asks = p.asked.length;
  clock?.advance(30_000);
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(p.asked.length).toBe(asks);
});

test('every preference is one line until "More" is pressed, and the longer words stand behind it', async () => {
  const mounted = await mount(selector('default', OFF));
  const words = (): string => text(mounted);
  expect(words()).toContain('Whichever answers first.');
  expect(words()).toContain('Through a relay server.');
  expect(words()).not.toContain('cannot read what passes');
  expect(words()).not.toContain('Opens on what answers first.');
  const toggle = must(mounted.container.querySelector<HTMLElement>('[data-carrier-preference-more]'), 'More');
  expect(toggle.textContent).toBe('More');
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  await press(mounted, 'More');
  expect(words()).toContain('Opens on what answers first.');
  expect(words()).toContain('cannot read what passes');
  expect(words()).not.toContain('Whichever answers first.');
  expect(toggle.textContent).toBe('Less');
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  // The names stay either way: a person who knows "Relay" and "WebRTC" finds them at once.
  for (const name of ['Relay only', 'WebRTC only', 'Tunnel only']) expect(words()).toContain(name);
  await mounted.unmount();
});
