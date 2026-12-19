/**
 * ONE SLOW-LINK BEHAVIOUR WHATEVER THE CARRIER: the same four drops of a held session light the indicator over a RELAYED
 * session and over a DIRECT one (it used to light only over the direct one).
 *
 * The relayed half is the production path end to end: the browser's router and relay carrier, the REAL rendezvous Durable
 * Object, and the daemon's real relay link over the real kernel session layer. The machine's own link to the rendezvous is
 * cut (a blip, a restart) and the rendezvous tells the browser's session the daemon left (`4404`) — which the drop log
 * records and the link-mode store reads. The direct half cuts the session's socket (`1006`, no close frame). Only the
 * network and the timers are scripted.
 */
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import type { PairedDaemon } from '@ferretry/app';
import {
  connector,
  fakeDeviceClaims,
  type Mounted,
  mount,
  unregisterDom,
  WebCryptoRelayCrypto,
} from '@ferretry/app/testing';
import { jsonResponse } from '@ferretry/kernel/contract';
import type { BrowserSocket } from '../../../app/adapters/browser-relay-dial.ts';
import { CarrierRouter } from '../../../app/carriers/router.ts';
import { type CarrierDropEnvironment, CarrierDropLog } from '../../../app/lib/carrier-drops.ts';
import { DROPS_TO_TURN_ON, OUTAGE_MS } from '../../../app/features/link-quality/detector.ts';
import { linkIndicatorView, newVisitForTest } from '../../../app/features/link-quality/link-indicator.tsx';
import { LinkModeStore } from '../../../app/features/link-quality/link-mode-store.ts';
import { BrowserNetwork, HandTimers } from '../../support/browser-network.ts';
import { type KernelFixture, kernelFixture } from '../../support/kernel-session.ts';
import { RELAY_ORIGIN, RendezvousBridge } from '../../support/rendezvous-bridge.ts';

const shellCrypto = new WebCryptoRelayCrypto();
const DIRECT = 'https://laptop.example.test';
const S = 1_000;
const ROUNDS = 4;

const bridges: RendezvousBridge[] = [];
afterEach(() => {
  for (const bridge of bridges.splice(0)) bridge.dispose();
});

/** The page's clock and drop log, and the link-mode store that reads them: the same wiring the browser composes. */
const linkMode = () => {
  const clock = { at: 1_000_000 };
  const environment: CarrierDropEnvironment = {
    now: () => clock.at,
    hiddenFor: () => undefined,
    online: () => true,
    network: () => undefined,
  };
  // Its own memory, never the page's: a log that fell back to the browser's storage would carry the earlier tests' drops.
  const items = new Map<string, string>();
  const log = new CarrierDropLog(environment, {
    getItem: key => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
  });
  const store = new LinkModeStore({ now: () => clock.at, drops: log });
  return { clock, log, store };
};

/** A paired device's transport through a router, over whatever sockets `openSocket` hands out. */
async function transportOver(
  fx: KernelFixture,
  log: CarrierDropLog,
  clock: { at: number },
  openSocket: (url: string) => BrowserSocket,
  carriers: PairedDaemon['carriers'],
) {
  const device = await fx.paired();
  fx.route = async () => jsonResponse({ ok: true });
  const timers = new HandTimers();
  const router = new CarrierRouter({
    openSocket,
    after: timers.after,
    now: () => clock.at,
    preference: () => 'auto',
    hostedRelay: async () => undefined,
    drops: log,
  });
  const daemon: PairedDaemon = {
    daemon: fx.daemonId,
    machine: 'laptop',
    deviceId: device.deviceId,
    address: DIRECT,
    pairedOver: 'direct',
    carriers,
    pairedAt: 1,
    lastSelectedAt: 1,
  };
  const claims = fakeDeviceClaims({
    claims: {
      [fx.daemonId]: {
        deviceId: device.deviceId,
        key: shellCrypto.deviceKeyHandle(device.privateKey),
        appSession: device.appSession,
      },
    },
  });
  const transport = await connector({
    crypto: shellCrypto,
    claims,
    carriers: [router.dialer()],
    direct: () => {
      throw new Error('the shell’s own direct dial is not used once Connections registered a carrier');
    },
  })(daemon);
  if (transport === undefined) throw new Error('no transport');
  return transport;
}

describe('four drops light the slow-link indicator over a relayed session and over a direct one alike', () => {
  test('RELAYED: the machine leaves the rendezvous four times, each outage apart: the mode turns on, and says why', async () => {
    // Arrange — a daemon admitted at the real rendezvous; the browser reaches only the rendezvous.
    const fx = await kernelFixture();
    const bridge = new RendezvousBridge();
    bridges.push(bridge);
    const { clock, log, store } = linkMode();
    await bridge.admitDaemon(fx);
    const transport = await transportOver(fx, log, clock, bridge.openSocket, [{ kind: 'relay', url: RELAY_ORIGIN }]);

    for (let round = 1; round <= ROUNDS; round += 1) {
      // Act — a session is serving, then the machine's own link to the rendezvous goes.
      await transport.request({ method: 'GET', path: '/v1/carriers' });
      await bridge.settle();
      expect(store.linkMode()).toBe(round > DROPS_TO_TURN_ON ? 'saver' : 'normal');
      await bridge.daemonLeaves();
      clock.at += OUTAGE_MS + 30 * S;
      // The daemon comes back, as a restarted machine does.
      await bridge.admitDaemon(fx);
    }

    // Assert — the rendezvous told the browser's sessions the daemon left, and that is a drop of this link, not noise.
    expect(log.snapshot().length).toBeGreaterThanOrEqual(ROUNDS);
    expect(new Set(log.snapshot().map(drop => drop.code))).toEqual(new Set([1006]));
    expect(new Set(log.snapshot().map(drop => drop.carrier))).toEqual(new Set(['relay']));
    expect(store.linkMode()).toBe('saver');
    expect(store.reason()?.kind).toBe('drops');
  });

  test('RELAYED: one restart that ends every session at once is one outage: the mode stays off', async () => {
    const fx = await kernelFixture();
    const bridge = new RendezvousBridge();
    bridges.push(bridge);
    const { clock, log, store } = linkMode();
    await bridge.admitDaemon(fx);
    const transport = await transportOver(fx, log, clock, bridge.openSocket, [{ kind: 'relay', url: RELAY_ORIGIN }]);
    await transport.request({ method: 'GET', path: '/v1/carriers' });
    await bridge.settle();

    await bridge.daemonLeaves();

    expect(log.snapshot().length).toBeGreaterThanOrEqual(1);
    expect(store.linkMode()).toBe('normal');
  });

  test('DIRECT: the socket is cut four times, each outage apart: the mode turns on, and says why', async () => {
    // Arrange — a direct address that carries; every socket the browser opens is kept so the test can cut it.
    const fx = await kernelFixture();
    const network = new BrowserNetwork(fx, { [new URL(DIRECT).host]: { kind: 'carries', carrier: 'direct' } });
    const sockets: BrowserSocket[] = [];
    const { clock, log, store } = linkMode();
    const transport = await transportOver(
      fx,
      log,
      clock,
      url => {
        const socket = network.openSocket(url);
        sockets.push(socket);
        return socket;
      },
      [{ kind: 'direct', url: DIRECT }],
    );

    for (let round = 1; round <= ROUNDS; round += 1) {
      // Act — a session is serving, then the browser's socket is cut with no close frame.
      await transport.request({ method: 'GET', path: '/v1/carriers' });
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(store.linkMode()).toBe(round > DROPS_TO_TURN_ON ? 'saver' : 'normal');
      for (const socket of sockets.splice(0)) socket.onclose?.({ code: 1006, reason: '' });
      await new Promise(resolve => setTimeout(resolve, 20));
      clock.at += OUTAGE_MS + 30 * S;
    }

    // Assert — the same verdict as over the relay.
    expect(new Set(log.snapshot().map(drop => drop.code))).toEqual(new Set([1006]));
    expect(new Set(log.snapshot().map(drop => drop.carrier))).toEqual(new Set(['direct']));
    expect(store.linkMode()).toBe('saver');
    expect(store.reason()?.kind).toBe('drops');
  });
});

/* ---------- what else could make the same drops show no icon on one install ---------- */

const END = { code: 1006, reason: 'cut', livedMs: 60_000, lastHeardMs: 1_000 };
const iconNow = () => document.querySelector<HTMLButtonElement>('[data-link-indicator-button]');
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  newVisitForTest();
});

/**
 * THIS FILE'S DOM DOES NOT OUTLIVE IT. `mount` registers happy-dom for the whole process, and `scripts/ci/test.sh` runs a
 * group of integration files in ONE `bun test` process: left registered, its `AbortSignal` reaches the next file's real
 * `fetch` ("signal is not of type AbortSignal"), which read as "could not reach" in every loopback test after this one.
 * The preload guard puts back only the five network classes, so the file takes its DOM down the way the app's own
 * integration files do: through the app's `unregisterDom` (it puts back everything the registrator replaced).
 */
afterAll(async () => {
  await mounted?.unmount();
  mounted = null;
  await unregisterDom();
});

describe('Offline does not hide the icon, and a browser that remembers does not change the verdict', () => {
  test('RELAYED: the machine stays away after the drops (the header would read Offline): the icon stays, and is still there when it returns', async () => {
    const fx = await kernelFixture();
    const bridge = new RendezvousBridge();
    bridges.push(bridge);
    const { clock, log, store } = linkMode();
    await bridge.admitDaemon(fx);
    const transport = await transportOver(fx, log, clock, bridge.openSocket, [{ kind: 'relay', url: RELAY_ORIGIN }]);
    const Indicator = linkIndicatorView(() => ({ mode: store }));
    mounted = await mount(<Indicator />);
    for (let round = 1; round <= ROUNDS; round += 1) {
      await transport.request({ method: 'GET', path: '/v1/carriers' });
      await bridge.settle();
      await bridge.daemonLeaves();
      clock.at += OUTAGE_MS + 30 * S;
      if (round < ROUNDS) await bridge.admitDaemon(fx);
    }
    await act(async () => undefined);
    expect(iconNow()).not.toBeNull();

    // The machine is not on the relay now: the next request is refused, and minutes pass with no session serving.
    await transport.request({ method: 'GET', path: '/v1/carriers' }).then(
      () => 'served',
      () => 'refused',
    );
    clock.at += 10 * 60_000;
    await act(async () => undefined);
    expect(store.linkMode()).toBe('saver');
    expect(iconNow()).not.toBeNull();

    // It comes back and serves: still there (nothing measured says the link is fast again).
    await bridge.admitDaemon(fx);
    await transport.request({ method: 'GET', path: '/v1/carriers' });
    await bridge.settle();
    await act(async () => undefined);
    expect(iconNow()).not.toBeNull();
  });

  test('a reload that finds the earlier drops in storage turns it on at once; an old stored switch is never read', async () => {
    const items = new Map<string, string>([['fy-link-mode-v1', 'off']]);
    const storage = {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
    };
    const clock = { at: 1_000_000 };
    const environment: CarrierDropEnvironment = {
      now: () => clock.at,
      hiddenFor: () => undefined,
      online: () => true,
      network: () => undefined,
    };
    const before = new CarrierDropLog(environment, storage);
    before.dropped('fy_daemon_a', 'relay', 'requests', END);
    clock.at += 60 * S;
    before.dropped('fy_daemon_a', 'relay', 'requests', END);
    clock.at += 30 * S;
    // A new page: a new log and a new store over the same storage.
    const after = new LinkModeStore({ now: () => clock.at, drops: new CarrierDropLog(environment, storage) });
    expect(after.linkMode()).toBe('saver');
    expect(items.get('fy-link-mode-v1')).toBe('off');
  });

  test('Hide for this visit holds through the same outage; a NEW outage brings the icon back; a reload does too', async () => {
    const { clock, log, store } = linkMode();
    const Indicator = linkIndicatorView(() => ({ mode: store }));
    mounted = await mount(<Indicator />);
    await act(async () => {
      log.dropped('fy_daemon_a', 'relay', 'requests', END);
      clock.at += 60 * S;
      log.dropped('fy_daemon_a', 'relay', 'requests', END);
    });
    expect(iconNow()).not.toBeNull();
    await act(async () => iconNow()?.click());
    await act(async () => document.querySelector<HTMLButtonElement>('[data-link-indicator-info]')?.click());
    await act(async () => document.querySelector<HTMLButtonElement>('[data-link-indicator-hide]')?.click());
    expect(iconNow()).toBeNull();
    // The other lane of the same cut, a second later: the same outage, nothing new to say.
    await act(async () => {
      clock.at += 1 * S;
      log.dropped('fy_daemon_a', 'relay', 'stream', END);
    });
    expect(store.linkMode()).toBe('saver');
    expect(iconNow()).toBeNull();
    // A cut a minute later is a new outage: the mode never went off, and the icon is back.
    await act(async () => {
      clock.at += 60 * S;
      log.dropped('fy_daemon_a', 'relay', 'requests', END);
    });
    expect(iconNow()).not.toBeNull();
    // Hidden again, then a reload (a new visit) brings it back with nothing new.
    await act(async () => iconNow()?.click());
    await act(async () => document.querySelector<HTMLButtonElement>('[data-link-indicator-info]')?.click());
    await act(async () => document.querySelector<HTMLButtonElement>('[data-link-indicator-hide]')?.click());
    expect(iconNow()).toBeNull();
    await act(async () => newVisitForTest());
    await mounted.unmount();
    mounted = await mount(<Indicator />);
    expect(iconNow()).not.toBeNull();
  });
});
