/**
 * "WebRTC only" OUTLIVES A RELOAD, whatever this device remembers of the machine.
 *
 * WebRTC has to be introduced: the page asks the machine for it through Connections' own client. The machine's plugin list
 * waits for a session, and under "WebRTC only" the session waits for that request, so the client must be there before the list
 * is. Drawn with the real App and ShellRuntime over Connections' own half as it ships (`shell.carriers`, `shell.introducer`,
 * its background views, its `WebRtcDialer`), sealed sessions and the real kernel session layer. Only the network and the
 * browser's peer connection are scripted: an answered offer opens channels that reach the kernel as the `webrtc` carrier.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import type { ConnectPorts, SurfaceEntry } from '@ferretry/app';
import { connector, ensureDom, fakeDeviceClaims, interact, WebCryptoRelayCrypto } from '@ferretry/app/testing';
import { CORE, renderSettingsShellOf, settingsSurface } from '@ferretry/app/testing/settings-shell';
import { UNLOCK_REQUIRED_CODE } from '@ferretry/core-gate/contract';
import { jsonResponse } from '@ferretry/kernel/contract';
import connections, { releaseConnect } from '../../../app/index.ts';
import type { BrowserSocket } from '../../../app/adapters/browser-relay-dial.ts';
import { CARRIER_PREFERENCE_KEY } from '../../../app/lib/carrier-preference.ts';
import manifest from '../../../manifest.ts';
import { BrowserNetwork } from '../../support/browser-network.ts';
import { kernelFixture } from '../../support/kernel-session.ts';
import { carriedOver } from '../../support/router-rig.ts';

ensureDom();

const RELAY = 'wss://relay.example';
const PEER = 'webrtc-peer.example';
/** A plugin the app and the machine can disagree about. */
const VOICE = 'voice';
const OFFER = '/v1/webrtc/offer';
/** What a locked machine answers (Gate's `unlockExempt`), as far as a page that opens asks for it. */
const BEFORE_AN_UNLOCK: ReadonlySet<string> = new Set(['/v1/plugins', '/v1/health', '/v1/security', '/v1/passkeys']);

const settle = async (): Promise<void> => {
  for (let i = 0; i < 60; i += 1) await interact(() => new Promise(resolve => setTimeout(resolve, 1)));
};

const undo: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const step of undo.splice(0).reverse()) await step();
});

/** The browser's peer connection: it gathers at once, and once an answer is in, each channel is a socket to the machine. */
function scriptedPeers(open: () => BrowserSocket) {
  return class {
    connectionState = 'new';
    iceGatheringState = 'new';
    localDescription: { sdp: string } | null = null;
    onicecandidate: ((event: { readonly candidate: null }) => void) | null = null;
    readonly #waiting: (() => void)[] = [];

    createDataChannel() {
      const channel = {
        readyState: 'connecting',
        binaryType: '',
        onopen: null as (() => void) | null,
        onclose: null as (() => void) | null,
        onmessage: null as ((event: { readonly data: unknown }) => void) | null,
        send: (_data: ArrayBuffer | string): void => undefined,
        close: (): void => undefined,
      };
      const start = (): void => {
        const socket = open();
        channel.send = data => socket.send(data as ArrayBuffer);
        channel.close = () => socket.close();
        socket.onopen = () => {
          channel.readyState = 'open';
          channel.onopen?.();
        };
        socket.onmessage = event => channel.onmessage?.(event);
        socket.onclose = () => channel.onclose?.();
      };
      if (this.connectionState === 'connected') start();
      else this.#waiting.push(start);
      return channel;
    }
    async createOffer() {
      return { type: 'offer', sdp: 'browser offer' };
    }
    async setLocalDescription(): Promise<void> {
      this.localDescription = { sdp: 'browser offer' };
      this.onicecandidate?.({ candidate: null });
    }
    async setRemoteDescription(): Promise<void> {
      this.connectionState = 'connected';
      for (const start of this.#waiting.splice(0)) start();
    }
    async getStats() {
      return [];
    }
    close(): void {
      this.connectionState = 'closed';
    }
  };
}

/** The page, opened (or loaded again) on a machine this device chose "WebRTC only" for. */
async function openPage(options: {
  /** Whether this device kept the machine's plugin list from its last visit. */
  readonly remembered: boolean;
  /** The machine's `voice` is of another build than the app's. */
  readonly otherBuild?: true;
  /** The machine wants its unlock: it answers what an unlock needs, and refuses the rest, the offer included. */
  readonly locked?: true;
}) {
  const fx = await kernelFixture();
  const device = await fx.paired();
  const network = new BrowserNetwork(fx, {
    [new URL(RELAY).host]: { kind: 'carries', carrier: 'relay' },
    [PEER]: { kind: 'carries', carrier: 'webrtc' },
  });
  const surfaces: SurfaceEntry[] = [
    ...(CORE as readonly SurfaceEntry[]),
    { ...settingsSurface(manifest, {}), app: connections },
    settingsSurface({ ...manifest, id: VOICE, title: 'Voice', ui: undefined, actions: undefined } as never, {}),
  ];
  const machineContracts = options.otherBuild === true ? { [VOICE]: 'of another build' } : undefined;
  fx.acceptStreams();
  fx.route = async request => {
    if (options.locked === true && !BEFORE_AN_UNLOCK.has(request.path))
      return jsonResponse({ error: 'confirm it is you', code: UNLOCK_REQUIRED_CODE }, 401);
    if (request.path === OFFER) return jsonResponse({ sdp: 'daemon answer' });
    if (request.path === '/v1/plugins')
      return jsonResponse({
        protocol: 1,
        plugins: surfaces.map(entry => ({
          id: entry.id,
          on: true,
          contract: machineContracts?.[entry.id as typeof VOICE] ?? entry.contract,
        })),
      });
    if (request.path === '/v1/carriers') return jsonResponse({ carriers: [{ kind: 'relay', url: RELAY }] });
    return jsonResponse({ ok: true });
  };

  const host = globalThis as { RTCPeerConnection?: unknown };
  const before = host.RTCPeerConnection;
  host.RTCPeerConnection = scriptedPeers(() => network.openSocket(`wss://${PEER}/v1/rendezvous/${fx.daemonId}/client`));
  localStorage.setItem(CARRIER_PREFERENCE_KEY, JSON.stringify({ [fx.daemonId]: 'webrtc' }));
  window.history.replaceState({}, '', `/d/${fx.daemonId}`);
  const root = document.createElement('div');
  document.body.append(root);
  const crypto = new WebCryptoRelayCrypto();
  let shell: ReturnType<typeof renderSettingsShellOf> | undefined;
  await interact(async () => {
    shell = renderSettingsShellOf(
      surfaces,
      {
        daemon: fx.daemonId,
        deviceId: device.deviceId,
        carriers: [{ kind: 'relay', url: RELAY }],
        remembered: options.remembered,
        machineContracts,
        connect: daemons => {
          const ports = {
            openSocket: network.openSocket,
            after: (delayMs: number, run: () => void) => void setTimeout(run, delayMs),
            now: () => Date.now(),
            daemons,
          } as unknown as ConnectPorts;
          undo.push(() => releaseConnect(ports));
          return connector({
            crypto,
            claims: fakeDeviceClaims({
              claims: {
                [fx.daemonId]: {
                  deviceId: device.deviceId,
                  key: crypto.deviceKeyHandle(device.privateKey),
                  appSession: device.appSession,
                },
              },
            }),
            carriers: connections.shell.carriers?.(ports) ?? [],
            direct: () => {
              throw new Error('Connections registered a carrier');
            },
          });
        },
      },
      root,
    );
  });
  undo.push(async () => {
    await interact(async () => shell?.unmount());
    shell?.forget();
    fx.layer.close();
    root.remove();
    host.RTCPeerConnection = before;
    localStorage.removeItem(CARRIER_PREFERENCE_KEY);
    window.history.replaceState({}, '', '/');
  });
  await settle();
  return { carried: () => carriedOver(fx), dialled: () => network.dialled.map(url => new URL(url).host) };
}

describe('"WebRTC only" after a reload', () => {
  for (const [name, options] of [
    ['with the plugin list this device kept', { remembered: true }],
    ['with a kept list of which one plugin is of another build', { remembered: true, otherBuild: true }],
    ['with no list kept', { remembered: false }],
  ] as const)
    test(`${name}: the page asks for WebRTC and is carried over it`, async () => {
      const page = await openPage(options);
      expect(page.carried()).toContain('/v1/plugins webrtc');
      // The relay introduced the two ends, once, and carried nothing of the page's own.
      expect(page.carried().filter(each => !each.endsWith(' webrtc'))).toEqual([`${OFFER} relay`]);
      expect(page.dialled().filter(host => host === new URL(RELAY).host)).toHaveLength(1);
    });

  test('a locked machine is asked for WebRTC and for what an unlock needs, and for nothing else', async () => {
    const page = await openPage({ remembered: false, locked: true });
    // The list is asked again at once after the refused offer, and now rides what introduces.
    for (let i = 0; i < 20 && !page.carried().includes('/v1/plugins relay'); i += 1) await settle();
    expect(page.carried()).toContain(`${OFFER} relay`);
    expect([...new Set(page.carried())].filter(each => each !== `${OFFER} relay`)).toEqual(['/v1/plugins relay']);
  });
});
