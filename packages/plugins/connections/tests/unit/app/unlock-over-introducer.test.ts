/**
 * Unlocking a machine under "WebRTC only" and "Tunnel only": the machine refuses to introduce either carrier until it is
 * unlocked, so the unlock itself takes the introducer (`app/carriers/router.ts`, UNLOCK_REQUESTS). Through the shell's
 * connector, sealed sessions, the router and the real kernel session layer; only the network and the dialer are scripted.
 */
import { describe, expect, test } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { UNLOCK_REQUIRED_CODE } from '@ferretry/core-gate/contract';
import { jsonResponse } from '@ferretry/kernel/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { createBrowserRelayDial } from '../../../app/adapters/browser-relay-dial.ts';
import type { CarrierPreference } from '../../../app/lib/carrier-preference.ts';
import { IntroducerRegistry } from '../../../app/lib/introducers.ts';
import { type WebRtcAttempt, WebRtcDialer } from '../../../app/lib/webrtc-carrier.ts';
import { carriedOver, rig } from '../../support/router-rig.ts';

const RELAY = 'wss://relay.example';
const TUNNEL = 'https://abc.tunnel.example';
const PEER_HOST = 'webrtc-peer.example';

/** Every request an unlock needs, in the order a first one makes them. */
const UNLOCK = [
  ['GET', '/v1/plugins'],
  ['GET', '/v1/security'],
  ['GET', '/v1/passkeys'],
  ['POST', '/v1/unlock/options'],
  ['POST', '/v1/passkeys/options'],
  ['POST', '/v1/passkeys'],
  ['POST', '/v1/passkeys/failure'],
  ['POST', '/v1/unlock'],
] as const;

/** The browser's own WebRTC dialer over a peer that gathers at once and never connects: only its offers matter here. */
const realDialer = () =>
  new WebRtcDialer({
    iceServers: [],
    timers: { setTimeout: () => 0, clearTimeout: () => undefined },
    createPeer: () => {
      const peer = {
        connectionState: 'new',
        iceGatheringState: 'new',
        localDescription: null as { sdp: string } | null,
        onicecandidate: null as ((event: { readonly candidate: null }) => void) | null,
        onicegatheringstatechange: null,
        onconnectionstatechange: null,
        createDataChannel: () => ({ readyState: 'connecting', binaryType: '', send() {}, close() {} }),
        createOffer: async () => ({ type: 'offer', sdp: 'browser offer' }),
        setLocalDescription: async () => {
          peer.localDescription = { sdp: 'browser offer' };
          peer.onicecandidate?.({ candidate: null });
        },
        setRemoteDescription: async () => undefined,
        getStats: async () => [],
        close() {},
      };
      return peer as never;
    },
  });

/** A device that chose `preference` for a machine with a relay, locked or not, and a WebRTC path that needs an offer. */
async function device(
  preference: CarrierPreference,
  options: { readonly locked: boolean; readonly relayDead?: true; readonly realDialer?: true },
) {
  const machine = { locked: options.locked, silent: false };
  const chosen = { preference };
  const introduced: string[] = [];
  let lanes = 0;
  const introducers = new IntroducerRegistry();
  const real = options.realDialer === true ? realDialer() : undefined;
  const r = await rig(
    {
      [new URL(RELAY).host]: options.relayDead === true ? { kind: 'dead' } : { kind: 'carries', carrier: 'relay' },
      [new URL(TUNNEL).host]: { kind: 'carries', carrier: 'tunnel' },
      [PEER_HOST]: { kind: 'carries', carrier: 'webrtc' },
    },
    [{ kind: 'relay', url: RELAY }],
    () => chosen.preference,
    null,
    undefined,
    (_fx, network, timers) => ({
      introduce: id => introducers.request(id),
      introducerLock: id => {
        lanes += 1;
        return introducers.lock(id);
      },
      webrtc: real ?? {
        release: () => undefined,
        dial: async (attempt: WebRtcAttempt) => {
          const answer = await attempt.request('/v1/webrtc/offer', { method: 'POST', body: '{}' });
          if (!answer.ok) throw new Error('the machine asks you to confirm it is you');
          return createBrowserRelayDial({ openSocket: network.openSocket, after: timers.after })(
            `wss://${PEER_HOST}/v1/rendezvous/${attempt.daemon.daemonId}/client`,
          );
        },
      },
    }),
  );
  const client = (asked: string[]) =>
    ({
      call: async (route: string) => {
        asked.push(route);
        if (machine.silent) throw new Error('the connection was lost');
        if (machine.locked) throw new DaemonCallError(401, UNLOCK_REQUIRED_CODE, 'confirm it is you');
        return { enabled: true, explicit: true, state: 'up', tunnelUrl: TUNNEL, sentence: 'Tunnel: up' };
      },
    }) as unknown as PluginClient;
  introducers.attach(r.fx.daemonId, client(introduced));
  /** An unpair and a pairing of the same machine again, as the shell does it: everything is cleared, then a new client. */
  const pairAgain = () => {
    const asked: string[] = [];
    introducers.clearDaemon(r.fx.daemonId);
    r.router.clearDaemon(r.fx.daemonId);
    introducers.attach(r.fx.daemonId, client(asked));
    return asked;
  };
  const transport = await r.connect();
  if (transport === undefined) throw new Error('no transport');
  const ask = async (method: string, path: string): Promise<unknown> =>
    await transport
      .request({ method, path, ...(method === 'GET' ? {} : { body: {} }) })
      .catch((error: unknown) => error);
  const offers = () => introduced.filter(route => route === 'POST /v1/webrtc/offer').length;
  const choose = (next: CarrierPreference) => {
    chosen.preference = next;
    r.router.rewalk(r.fx.daemonId);
  };
  return {
    r,
    machine,
    introducers,
    introduced,
    lanes: () => lanes,
    offers,
    choose,
    pairAgain,
    ask,
    carried: () => carriedOver(r.fx),
  };
}

describe('unlocking under a choice that needs the machine unlocked first', () => {
  for (const preference of ['webrtc', 'tunnel'] as const)
    test(`"${preference} only": the unlock goes the way the offer went, and nothing else does`, async () => {
      const d = await device(preference, { locked: true });
      // The page's first read finds the machine locked: the carrier could not be introduced.
      expect(await d.ask('GET', '/v1/projects')).toBeInstanceOf(Error);

      for (const [method, path] of UNLOCK) await d.ask(method, path);
      expect(d.carried()).toEqual(UNLOCK.map(([, path]) => `${path} relay`));
      // The unlock is no offer and asks for none: only the first read did.
      expect(d.introduced).toHaveLength(1);

      // Everything else still waits for the chosen carrier, a neighbour of an unlock path and another method included.
      for (const [method, path] of [
        ['GET', '/v1/projects'],
        ['GET', '/v1/plugins/list'],
        ['POST', '/v1/step-up'],
        ['POST', '/v1/step-up/options'],
        ['POST', '/v1/passkeys/registration-window'],
        ['GET', '/v1/unlock'],
        ['PATCH', '/v1/security'],
        ['DELETE', '/v1/passkeys'],
      ] as const)
        expect(await d.ask(method, path)).toBeInstanceOf(Error);
      expect(d.carried()).toHaveLength(UNLOCK.length);
      d.r.fx.layer.close();
    });

  test('once unlocked, WebRTC is introduced and carries everything, the unlock routes too', async () => {
    const d = await device('webrtc', { locked: true });
    await d.ask('GET', '/v1/projects');
    await d.ask('POST', '/v1/unlock');
    d.machine.locked = false;

    await d.ask('GET', '/v1/projects');
    await d.ask('GET', '/v1/passkeys');

    expect(d.carried()).toEqual(['/v1/unlock relay', '/v1/projects webrtc', '/v1/passkeys webrtc']);
    d.r.fx.layer.close();
  });

  test('the very next request after a confirmed unlock rides the chosen carrier, the plugin list first', async () => {
    const d = await device('webrtc', { locked: true });
    await d.ask('GET', '/v1/projects');
    await d.ask('POST', '/v1/unlock');
    d.machine.locked = false;

    await d.ask('GET', '/v1/plugins');
    await d.ask('GET', '/v1/passkeys');

    expect(d.carried()).toEqual(['/v1/unlock relay', '/v1/plugins webrtc', '/v1/passkeys webrtc']);
    d.r.fx.layer.close();
  });

  test('an unlock the machine refused confirms nothing: the next try still has a way', async () => {
    const d = await device('webrtc', { locked: true });
    d.r.fx.route = async request =>
      request.path === '/v1/unlock' ? jsonResponse({ error: 'no' } as never, 403) : jsonResponse({} as never);
    await d.ask('GET', '/v1/projects');
    await d.ask('POST', '/v1/unlock');
    await d.ask('POST', '/v1/unlock/options');

    expect(d.carried()).toEqual(['/v1/unlock relay', '/v1/unlock/options relay']);
    d.r.fx.layer.close();
  });

  test('an unlock confirmed under Auto counts when the person then chooses "WebRTC only"', async () => {
    const d = await device('auto', { locked: true });
    await d.ask('GET', '/v1/projects');
    expect(d.offers()).toBe(1);
    await d.ask('POST', '/v1/unlock');
    d.machine.locked = false;
    d.choose('webrtc');

    await d.ask('GET', '/v1/passkeys');

    expect(d.carried()).toEqual(['/v1/projects relay', '/v1/unlock relay', '/v1/passkeys webrtc']);
    d.r.fx.layer.close();
  });

  test('a tunnel lookup that got no answer is still not repeated for its 30 seconds, locked machine or not', async () => {
    const d = await device('tunnel', { locked: true });
    await d.ask('GET', '/v1/projects');
    await d.ask('GET', '/v1/projects');
    // The lock's own refusal is asked again each time.
    expect(d.introduced).toHaveLength(2);
    d.machine.silent = true;
    for (let i = 0; i < 3; i += 1) await d.ask('GET', '/v1/projects');
    expect(d.introduced).toHaveLength(3);
    d.r.fx.layer.close();
  });

  test('a machine paired again is asked through its new client, not through the request the dialer kept', async () => {
    const d = await device('webrtc', { locked: true, realDialer: true });
    await d.ask('GET', '/v1/projects');
    await d.ask('GET', '/v1/projects');
    expect(d.offers()).toBe(2);

    const asked = d.pairAgain();
    const again = await d.r.connect();
    await again?.request({ method: 'GET', path: '/v1/projects' }).catch(() => undefined);

    expect(asked).toEqual(['POST /v1/webrtc/offer']);
    expect(d.offers()).toBe(2);
    d.r.fx.layer.close();
  });

  test('a late confirmed unlock of the old pairing clears nothing of the new one', async () => {
    const d = await device('webrtc', { locked: true });
    const made = d.r.router.dialer().control?.lane;
    const old = made?.(d.r.daemon);
    await d.ask('GET', '/v1/projects');
    expect(old?.rides('POST', '/v1/unlock')).toBe(true);

    d.pairAgain();
    const lane = made?.(d.r.daemon);
    await d.introducers.request(d.r.fx.daemonId)?.('/v1/webrtc/offer', { method: 'POST' });
    expect(lane?.rides('POST', '/v1/unlock')).toBe(true);
    // What the old pairing's lane was told belongs to it, and it sends nothing over the introducer any more.
    expect(old?.rides('POST', '/v1/unlock')).toBe(false);

    old?.answered('POST', '/v1/unlock', 200);
    expect(lane?.rides('POST', '/v1/unlock')).toBe(true);
    lane?.answered('POST', '/v1/unlock', 200);
    expect(lane?.rides('POST', '/v1/unlock')).toBe(false);
    d.r.fx.layer.close();
  });

  test('once unlocked, "Tunnel only" asks where the tunnel is again at once', async () => {
    const d = await device('tunnel', { locked: true });
    await d.ask('GET', '/v1/projects');
    await d.ask('POST', '/v1/unlock');
    d.machine.locked = false;

    await d.ask('GET', '/v1/projects');

    expect(d.introduced).toEqual(['GET /v1/tunnel', 'GET /v1/tunnel']);
    expect(d.carried()).toEqual(['/v1/unlock relay', '/v1/projects tunnel']);
    d.r.fx.layer.close();
  });

  test('Auto: a machine that refuses the offer because it is locked has answered it, so WebRTC is not passed over', async () => {
    const d = await device('auto', { locked: true, relayDead: true });
    for (let walk = 1; walk <= 3; walk += 1) {
      expect(await d.ask('GET', '/v1/projects')).toBeInstanceOf(Error);
      expect(d.offers()).toBe(walk);
    }
    d.machine.locked = false;
    await d.ask('GET', '/v1/projects');
    expect(d.carried()).toEqual(['/v1/projects webrtc']);
    d.r.fx.layer.close();
  });

  test('a machine that is not locked never sees an unlock route on the introducer', async () => {
    const d = await device('webrtc', { locked: false });
    for (const [method, path] of UNLOCK) await d.ask(method, path);
    expect(d.carried()).toEqual(UNLOCK.map(([, path]) => `${path} webrtc`));
    // One transport asked for its lane once, so what it may tell belongs to the pairing it was made for.
    expect(d.lanes()).toBe(1);
    d.r.fx.layer.close();
  });

  test('"Relay only" and Auto open no second session for an unlock: they carry it themselves', async () => {
    for (const preference of ['relay', 'auto'] as const) {
      const d = await device(preference, { locked: true });
      await d.ask('GET', '/v1/projects');
      const dialled = d.r.network.dialled.length;
      for (const [method, path] of UNLOCK) await d.ask(method, path);
      expect(d.carried()).toEqual(['/v1/projects relay', ...UNLOCK.map(([, path]) => `${path} relay`)]);
      expect(d.r.network.dialled).toHaveLength(dialled);
      d.r.fx.layer.close();
    }
  });
});
