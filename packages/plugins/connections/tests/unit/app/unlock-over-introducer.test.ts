/**
 * Unlocking a machine under "WebRTC only" and "Tunnel only": the machine refuses to introduce either carrier until it is
 * unlocked, so the unlock itself takes the introducer (`app/carriers/router.ts`, UNLOCK_REQUESTS). Through the shell's
 * connector, sealed sessions, the router and the real kernel session layer; only the network and the dialer are scripted.
 */
import { describe, expect, test } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { UNLOCK_REQUIRED_CODE } from '@ferretry/core-gate/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { createBrowserRelayDial } from '../../../app/adapters/browser-relay-dial.ts';
import type { CarrierPreference } from '../../../app/lib/carrier-preference.ts';
import { IntroducerRegistry } from '../../../app/lib/introducers.ts';
import type { WebRtcAttempt } from '../../../app/lib/webrtc-carrier.ts';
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

/** A device that chose `preference` for a machine with a relay, locked or not, and a WebRTC path that needs an offer. */
async function device(preference: CarrierPreference, options: { readonly locked: boolean; readonly relayDead?: true }) {
  const machine = { locked: options.locked };
  const introduced: string[] = [];
  const introducers = new IntroducerRegistry();
  const r = await rig(
    {
      [new URL(RELAY).host]: options.relayDead === true ? { kind: 'dead' } : { kind: 'carries', carrier: 'relay' },
      [new URL(TUNNEL).host]: { kind: 'carries', carrier: 'tunnel' },
      [PEER_HOST]: { kind: 'carries', carrier: 'webrtc' },
    },
    [{ kind: 'relay', url: RELAY }],
    preference,
    null,
    undefined,
    (_fx, network, timers) => ({
      introduce: id => introducers.request(id),
      introducerLocked: id => introducers.locked(id),
      webrtc: {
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
  introducers.attach(r.fx.daemonId, {
    call: async (route: string) => {
      introduced.push(route);
      if (machine.locked) throw new DaemonCallError(401, UNLOCK_REQUIRED_CODE, 'confirm it is you');
      return { enabled: true, explicit: true, state: 'up', tunnelUrl: TUNNEL, sentence: 'Tunnel: up' };
    },
  } as unknown as PluginClient);
  const transport = await r.connect();
  if (transport === undefined) throw new Error('no transport');
  const ask = async (method: string, path: string): Promise<unknown> =>
    await transport
      .request({ method, path, ...(method === 'GET' ? {} : { body: {} }) })
      .catch((error: unknown) => error);
  const offers = () => introduced.filter(route => route === 'POST /v1/webrtc/offer').length;
  return { r, machine, introduced, offers, ask, carried: () => carriedOver(r.fx) };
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
